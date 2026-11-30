"""Read backup snapshots and restore verified files to a separate directory or in-place."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import time
import uuid
from pathlib import Path, PurePosixPath, PureWindowsPath

from . import backup, config, experiment, groups as grouping
from .util import CHUNK, read_json, sha256_file, write_json

SNAPSHOT_ID = re.compile(r"[A-Za-z0-9_-]{1,80}")
DIGEST = re.compile(r"[a-f0-9]{64}")
WS_MARKER_RE = re.compile(r"^工作空间/ws-[a-f0-9]{32}/\.expvault/workspace\.json$")


def target_directory(path):
    path = Path(path).resolve()
    marker = path / backup.TARGET_MARK
    folders = [path / name for name in (backup.SNAP_DIR, backup.OBJ_DIR)]
    if (not marker.is_file() or marker.is_symlink() or not (path / backup.SNAP_DIR).is_dir()
            or any(folder.resolve() != folder for folder in folders)):
        raise ValueError("请选择包含 expvault-target.json 和 snapshots 文件夹的备份根目录")
    return path


def _manifest_scope(manifest, files):
    scope = manifest.get("scope")
    if scope in ("vault", "workspace"):
        return scope
    if any(isinstance(f, dict) and str(f.get("p", "")).startswith("工作空间/") for f in files):
        return "vault"
    return "workspace"


def snapshots(target):
    items = []
    for manifest in backup.list_snapshots(target):
        identity = manifest.get("id")
        files = manifest.get("files")
        if (not isinstance(identity, str) or not SNAPSHOT_ID.fullmatch(identity)
                or manifest["_file"] != identity + ".json" or not isinstance(files, list)):
            continue
        stats = manifest.get("stats")
        total = stats.get("bytes") if isinstance(stats, dict) else None
        scope = _manifest_scope(manifest, files)
        ws_list = manifest.get("workspaces") if isinstance(manifest.get("workspaces"), list) else []
        items.append({
            "id": identity,
            "created_at": manifest.get("created_at") or "",
            "kind": manifest.get("kind") or "incremental",
            "scope": scope,
            "selection": manifest.get("selection") or "all",
            "workspaces": [{"id": str(w.get("id", "")), "name": str(w.get("name", ""))} for w in ws_list if isinstance(w, dict)],
            "files": len(files),
            "bytes": total if type(total) is int and total >= 0 else None,
        })
    return items


def relative_file(name):
    if not isinstance(name, str) or not name or "\\" in name:
        raise ValueError("备份中存在无效文件路径")
    path = PurePosixPath(name)
    if (path.is_absolute() or PureWindowsPath(name).drive or path.as_posix() != name
            or any(part in (".", "..") or "\0" in part for part in path.parts)
            or not path.parts):
        raise ValueError("备份中存在无效文件路径")
    # Only allow portable workspace catalog/markers inside .expvault; never allow runtime/lock/secret files.
    if any(part.casefold() == ".expvault" for part in path.parts):
        if name != ".expvault/workspaces.json" and not WS_MARKER_RE.fullmatch(name):
            raise ValueError("备份中存在不允许恢复的内部状态路径")
    if os.name == "nt" and any(part.rstrip(" .") != part or PureWindowsPath(part).is_reserved()
                               or any(ord(char) < 32 or char in '<>:"|?*' for char in part)
                               for part in path.parts):
        raise ValueError("备份中有 Windows 无法恢复的文件名")
    return path


def snapshot_files(target, identity, contains="", workspace_id=""):
    if not isinstance(identity, str) or not SNAPSHOT_ID.fullmatch(identity):
        raise ValueError("快照编号无效")
    index = target / backup.SNAP_DIR / (identity + ".json")
    if index.is_symlink() or not index.is_file():
        raise ValueError("快照清单不存在或无法读取")
    manifest = backup.get_snapshot(target, identity)
    if manifest.get("id") != identity or not isinstance(manifest.get("files"), list):
        raise ValueError("快照清单无效")
    entries = {}
    for entry in manifest["files"]:
        if not isinstance(entry, dict):
            raise ValueError("快照文件记录无效")
        name, key, length = entry.get("p"), entry.get("h"), entry.get("s")
        relative_file(name)
        if name in entries or not isinstance(key, str) or not DIGEST.fullmatch(key) or type(length) is not int or length < 0:
            raise ValueError("快照文件记录无效")
        entries[name] = {"path": name, "sha256": key, "size": length}
    matches = list(entries.values())
    if workspace_id:
        if workspace_id == "default":
            matches = [item for item in matches if not item["path"].startswith("工作空间/") and item["path"] != ".expvault/workspaces.json"]
        elif re.fullmatch(r"[a-f0-9]{32}", workspace_id):
            prefix = f"工作空间/ws-{workspace_id}/"
            matches = [item for item in matches if item["path"].startswith(prefix) or item["path"] == ".expvault/workspaces.json"]
        else:
            raise ValueError("工作空间编号无效")
    if contains:
        needle = contains.casefold()
        matches = [item for item in matches if needle in item["path"].casefold() or item["path"] == ".expvault/workspaces.json" and workspace_id]
    return manifest, matches


def object_file(target, entry):
    path = backup.object_path(target, entry["sha256"])
    # Objects must be regular files inside the selected backup; never follow links.
    relative = path.relative_to(target)
    if not path.resolve().is_relative_to(target) or any((target / part).is_symlink() for part in (relative, *relative.parents)):
        raise ValueError("备份对象不能使用符号链接")
    if not path.is_file() or path.stat().st_size != entry["size"]:
        return None
    return path


def destination_path(value, target, library):
    if not isinstance(value, str) or not value or "\0" in value:
        raise ValueError("请输入恢复目录的绝对路径")
    path = Path(value).expanduser()
    if not path.is_absolute() or path.is_symlink():
        raise ValueError("请选择一个独立目录的绝对路径")
    path = path.resolve()
    for protected in (target, library):
        if path == protected or protected in path.parents or path in protected.parents:
            raise ValueError("恢复目录须与当前实验库和备份目录分开")
    if path.exists() and (not path.is_dir() or any(path.iterdir())):
        raise ValueError("请选择新目录或空目录")
    return path


def restore_preview(target, identity, contains, destination, library, *, workspace_id=""):
    manifest, entries = snapshot_files(target, identity, contains, workspace_id=workspace_id)
    path = destination_path(destination, target, library)
    missing = [item["path"] for item in entries if object_file(target, item) is None]
    return {"destination": str(path), "files": len(entries), "bytes": sum(item["size"] for item in entries),
            "scope": _manifest_scope(manifest, manifest.get("files", [])),
            "missing_count": len(missing), "missing": missing[:20]}


def restore(target, identity, contains, destination, library, *, job_id, progress, cancel, workspace_id=""):
    manifest, entries = snapshot_files(target, identity, contains, workspace_id=workspace_id)
    path = destination_path(destination, target, library)
    if not entries:
        raise ValueError("没有匹配的文件可恢复")
    path.parent.mkdir(parents=True, exist_ok=True)
    total = sum(item["size"] for item in entries)
    if shutil.disk_usage(path.parent).free < total:
        raise ValueError("恢复目录所在磁盘空间不足")
    with tempfile.TemporaryDirectory(prefix=".expvault-restore-", dir=path.parent) as staging:
        staged = Path(staging) / "files"
        staged.mkdir()
        done = 0
        report_at = 0.0
        for index, item in enumerate(entries, start=1):
            if cancel.is_set():
                raise InterruptedError
            source = object_file(target, item)
            name = item["path"]
            if source is None:
                raise ValueError(f"备份中缺少完整文件：{name}")
            output = staged / relative_file(name)
            output.parent.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256()
            message = f"正在恢复 {index}/{len(entries)} · {name}"
            if time.monotonic() >= report_at:
                progress(done if total else index-1, total or len(entries), message)
                report_at = time.monotonic() + .5
            with source.open("rb") as src, output.open("xb") as dst:
                timestamp = os.fstat(src.fileno())
                while block := src.read(CHUNK):
                    if cancel.is_set():
                        raise InterruptedError
                    dst.write(block)
                    digest.update(block)
                    done += len(block)
                    if time.monotonic() >= report_at:
                        progress(done, total, message)
                        report_at = time.monotonic() + .5
            if digest.hexdigest() != item["sha256"] or output.stat().st_size != item["size"]:
                raise ValueError(f"备份文件校验失败：{name}")
            os.utime(output, ns=(timestamp.st_atime_ns, timestamp.st_mtime_ns))
        can_open = not contains and not workspace_id and (staged / config.CONFIG_NAME).is_file()
        if can_open:
            write_json(staged / ".expvault/restore.json", {"job_id": job_id})
        if cancel.is_set():
            raise InterruptedError
        # A concurrent restore or another process may have filled the destination.
        destination_path(str(path), target, library)
        if path.exists():
            path.rmdir()
        os.replace(staged, path)
    return {"destination": str(path), "files": len(entries), "bytes": total,
            "can_open": can_open,
            "scope": _manifest_scope(manifest, manifest.get("files", [])),
            "source_root": manifest.get("root", "")}


def _prepare_single_library(folder, source_root):
    config_path = folder / config.CONFIG_NAME
    if config_path.is_symlink():
        raise ValueError("恢复副本的配置不能是符号链接")
    raw = read_json(config_path, None)
    if not isinstance(raw, dict):
        raise ValueError("恢复副本缺少有效的实验库配置")
    defaults = config.default_config(folder)
    paths = raw.get("paths", {})
    if not isinstance(paths, dict) or not isinstance(source_root, str):
        raise ValueError("恢复副本的目录配置无效")
    data = paths.get("data", defaults["paths"]["data"])
    if not isinstance(data, str):
        raise ValueError("恢复副本的数据路径无效")
    flavour = PureWindowsPath if PureWindowsPath(data).drive else PurePosixPath
    parsed = flavour(data)
    if parsed.is_absolute():
        try:
            data = parsed.relative_to(flavour(source_root)).as_posix()
        except ValueError:
            raise ValueError("快照的数据路径位于原实验库之外") from None
    else:
        data = data.replace("\\", "/")
    if data != ".":
        relative_file(data)
    if not (folder / data).resolve().is_relative_to(folder):
        raise ValueError("恢复副本的数据目录超出副本范围")
    effective = {key: raw[key] for key in ("schema", "project", "operator", "structure", "naming", "export", "created_at", "version") if key in raw}
    effective["paths"] = {**defaults["paths"], "data": data, "db": ".expvault/restored-index/expvault.db",
                          "log": ".expvault/restored-index/events.jsonl"}
    effective["backup"] = {**defaults["backup"], "targets": defaults["backup"]["targets"][:1]}
    runtime = folder / ".expvault"
    if runtime.is_symlink():
        raise ValueError("恢复副本的状态目录不能是符号链接")
    runtime.mkdir(exist_ok=True)
    original = runtime / "restored-config.json"
    if not original.exists():
        with original.open("xb") as archive:
            archive.write(config_path.read_bytes())
    write_json(config_path, effective)
    ctx = config.load(folder)
    try:
        experiment.rebuild_index(ctx)
        grouping.hydrate_index(ctx)
    finally:
        if ctx._db is not None:
            ctx.db.close()


def prepare_library(folder, source_root):
    """Keep the copy's paths local and rebuild database(s) for default and all sub-workspaces."""
    folder = Path(folder).resolve()
    _prepare_single_library(folder, source_root)
    ws_container = folder / "工作空间"
    if ws_container.is_dir() and not ws_container.is_symlink():
        for ws_dir in sorted(ws_container.iterdir()):
            if (ws_dir.is_dir() and not ws_dir.is_symlink()
                    and re.fullmatch(r"ws-[a-f0-9]{32}", ws_dir.name)
                    and (ws_dir / config.CONFIG_NAME).is_file()):
                ws_source = (source_root.rstrip("/\\") + "/工作空间/" + ws_dir.name) if source_root else ""
                _prepare_single_library(ws_dir, ws_source)


def _merge_workspaces_catalog(dest_path: Path, snap_bytes: bytes, *, prefer_snapshot: bool = False) -> bool:
    """Safely merge .expvault/workspaces.json without losing existing registered workspaces."""
    try:
        snap_data = json.loads(snap_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return False
    if not isinstance(snap_data, dict) or snap_data.get("version") != 1 or not isinstance(snap_data.get("items"), list):
        return False
    cur_data = read_json(dest_path, None)
    if not isinstance(cur_data, dict) or cur_data.get("version") != 1 or not isinstance(cur_data.get("items"), list):
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        write_json(dest_path, snap_data)
        return True
    merged_by_id = {}
    for item in cur_data["items"]:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            merged_by_id[item["id"]] = dict(item)
    changed = False
    for item in snap_data["items"]:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            continue
        wid = item["id"]
        if wid not in merged_by_id:
            merged_by_id[wid] = dict(item)
            changed = True
        elif prefer_snapshot and merged_by_id[wid] != item:
            merged_by_id[wid] = dict(item)
            changed = True
    if changed:
        selected = cur_data.get("selected", "default")
        if selected != "default" and selected not in merged_by_id:
            selected = "default"
        write_json(dest_path, {"version": 1, "selected": selected, "items": list(merged_by_id.values())})
    return changed


def _is_config_rel(rel: str) -> bool:
    return rel == config.CONFIG_NAME or bool(re.fullmatch(r"工作空间/ws-[a-f0-9]{32}/config\.json", rel))


def _write_verified_file(source: Path, dest: Path, expected_sha256: str, expected_size: int,
                         *, cancel=None, progress_cb=None):
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.restore-{uuid.uuid4().hex[:8]}.part")
    digest = hashlib.sha256()
    written = 0
    try:
        with source.open("rb") as src, tmp.open("xb") as dst:
            timestamp = os.fstat(src.fileno())
            while block := src.read(CHUNK):
                if cancel and cancel.is_set():
                    raise InterruptedError
                dst.write(block)
                digest.update(block)
                written += len(block)
                if progress_cb:
                    progress_cb(len(block))
            dst.flush()
            os.fsync(dst.fileno())
        if digest.hexdigest() != expected_sha256 or written != expected_size:
            raise ValueError(f"备份文件校验失败：{dest.name}")
        os.utime(tmp, ns=(timestamp.st_atime_ns, timestamp.st_mtime_ns))
        os.replace(tmp, dest)
    finally:
        tmp.unlink(missing_ok=True)


def _affected_workspace_names(entries, manifest):
    ws_map = {"default": "默认工作空间"}
    for w in manifest.get("workspaces") or []:
        if isinstance(w, dict) and w.get("id"):
            ws_map[w["id"]] = w.get("name") or w["id"]
    touched = []
    seen = set()
    for item in entries:
        p = item["path"]
        if p == ".expvault/workspaces.json":
            continue
        m = re.match(r"^工作空间/ws-([a-f0-9]{32})/", p)
        wid = m.group(1) if m else "default"
        if wid not in seen:
            seen.add(wid)
            touched.append({"id": wid, "name": ws_map.get(wid, f"工作空间 {wid[:8]}")})
    return touched


def restore_inplace_preview(target, identity, contains, dest_root, mode="merge", *, workspace_id=""):
    """预览恢复到当前实验库的变更（不写入磁盘）。"""
    if mode not in ("merge", "overwrite"):
        raise ValueError("恢复模式无效，请选择仅补回缺失文件或覆盖恢复")
    dest_root = Path(dest_root).expanduser().resolve()
    manifest, entries = snapshot_files(target, identity, contains, workspace_id=workspace_id)
    missing = []
    to_create = []
    to_overwrite = []
    to_skip = 0
    bytes_to_write = 0

    for item in entries:
        rel = item["path"]
        src = object_file(target, item)
        if src is None:
            missing.append(rel)
            continue
        dst = dest_root / relative_file(rel)
        if dst.is_symlink():
            raise ValueError(f"目标路径是符号链接，无法安全恢复：{rel}")
        if rel == ".expvault/workspaces.json":
            if not dst.exists():
                to_create.append(rel)
                bytes_to_write += item["size"]
            else:
                to_skip += 1
            continue
        if _is_config_rel(rel) and dst.exists() and mode == "merge":
            to_skip += 1
            continue
        if not dst.exists():
            to_create.append(rel)
            bytes_to_write += item["size"]
        elif mode == "merge":
            to_skip += 1
        else:
            try:
                same = dst.is_file() and dst.stat().st_size == item["size"] and sha256_file(dst) == item["sha256"]
            except OSError:
                same = False
            if same:
                to_skip += 1
            else:
                to_overwrite.append(rel)
                bytes_to_write += item["size"]

    return {
        "destination": str(dest_root),
        "mode": mode,
        "snapshot": manifest["id"],
        "scope": _manifest_scope(manifest, manifest.get("files", [])),
        "total_matched": len(entries),
        "to_create": len(to_create),
        "to_overwrite": len(to_overwrite),
        "to_skip": to_skip,
        "bytes_to_write": bytes_to_write,
        "missing_count": len(missing),
        "missing": missing[:20],
        "workspaces": _affected_workspace_names(entries, manifest),
        "sample_create": to_create[:15],
        "sample_overwrite": to_overwrite[:15],
    }


def restore_inplace(target, identity, contains, dest_root, mode="merge", *, workspace_id="",
                    progress=None, cancel=None, actor=None):
    """从快照直接恢复到当前实验库，并重建受影响工作空间的索引。"""
    if mode not in ("merge", "overwrite"):
        raise ValueError("恢复模式无效，请选择仅补回缺失文件或覆盖恢复")
    dest_root = Path(dest_root).expanduser().resolve()
    manifest, entries = snapshot_files(target, identity, contains, workspace_id=workspace_id)
    if not entries:
        raise ValueError("没有匹配的文件可恢复")

    # Verify all required objects exist before touching the vault.
    missing = [item["path"] for item in entries if object_file(target, item) is None]
    if missing:
        raise ValueError(f"备份缺少 {len(missing)} 个完整文件，无法恢复：{missing[0]}")

    total_bytes = sum(item["size"] for item in entries)
    if shutil.disk_usage(dest_root).free < total_bytes + 32 * 1024**2:
        raise ValueError("当前实验库所在磁盘空间不足")

    created = 0
    overwritten = 0
    skipped = 0
    written_bytes = 0
    done = 0
    report_at = 0.0

    def _tick(delta, msg):
        nonlocal done, report_at
        done += delta
        if progress and time.monotonic() >= report_at:
            progress(done if total_bytes else 1, total_bytes or len(entries), msg)
            report_at = time.monotonic() + 0.35

    for index, item in enumerate(entries, start=1):
        if cancel and cancel.is_set():
            raise InterruptedError
        rel = item["path"]
        src = object_file(target, item)
        if src is None:
            raise ValueError(f"备份中缺少完整文件：{rel}")
        dst = dest_root / relative_file(rel)
        if not dst.resolve().is_relative_to(dest_root) or dst.is_symlink():
            raise ValueError(f"恢复路径越界或为符号链接：{rel}")

        msg = f"正在恢复 {index}/{len(entries)} · {rel}"
        if progress and time.monotonic() >= report_at:
            progress(done if total_bytes else index - 1, total_bytes or len(entries), msg)
            report_at = time.monotonic() + 0.35

        if rel == ".expvault/workspaces.json":
            raw = src.read_bytes()
            if hashlib.sha256(raw).hexdigest() != item["sha256"]:
                raise ValueError(f"备份文件校验失败：{rel}")
            changed = _merge_workspaces_catalog(dst, raw, prefer_snapshot=(mode == "overwrite"))
            if changed:
                created += 1
                written_bytes += item["size"]
            else:
                skipped += 1
            done += item["size"]
            continue

        if _is_config_rel(rel) and dst.exists():
            if mode == "merge":
                skipped += 1
                done += item["size"]
                continue
            # Overwrite mode: preserve local storage (e.g. NAS id) and db/log paths if present.
            raw = src.read_bytes()
            if hashlib.sha256(raw).hexdigest() != item["sha256"]:
                raise ValueError(f"备份文件校验失败：{rel}")
            try:
                snap_cfg = json.loads(raw.decode("utf-8"))
                cur_cfg = read_json(dst, {}) or {}
                if isinstance(snap_cfg, dict) and isinstance(cur_cfg, dict):
                    if "storage" in cur_cfg:
                        snap_cfg["storage"] = cur_cfg["storage"]
                    if isinstance(cur_cfg.get("paths"), dict) and isinstance(snap_cfg.get("paths"), dict):
                        for k in ("db", "log", "backup", "report"):
                            if k in cur_cfg["paths"]:
                                snap_cfg["paths"][k] = cur_cfg["paths"][k]
                    write_json(dst, snap_cfg)
                    overwritten += 1
                    written_bytes += item["size"]
                    done += item["size"]
                    continue
            except Exception:
                pass

        existed = dst.exists()
        if existed and mode == "merge":
            skipped += 1
            done += item["size"]
            continue
        if existed and mode == "overwrite":
            try:
                if dst.is_file() and dst.stat().st_size == item["size"] and sha256_file(dst) == item["sha256"]:
                    skipped += 1
                    done += item["size"]
                    continue
            except OSError:
                pass

        _write_verified_file(src, dst, item["sha256"], item["size"], cancel=cancel,
                             progress_cb=lambda n, m=msg: _tick(n, m))
        if existed:
            overwritten += 1
        else:
            created += 1
        written_bytes += item["size"]

    # Rebuild SQLite indexes (and publish NAS checksums if NAS writer) across all workspaces in dest_root.
    if progress:
        progress(95, 100, "正在重建实验库索引…")
    rebuilt = []
    candidate_roots = [dest_root]
    ws_container = dest_root / "工作空间"
    if ws_container.is_dir() and not ws_container.is_symlink():
        for ws_dir in sorted(ws_container.iterdir()):
            if (ws_dir.is_dir() and not ws_dir.is_symlink()
                    and re.fullmatch(r"ws-[a-f0-9]{32}", ws_dir.name)
                    and (ws_dir / config.CONFIG_NAME).is_file()):
                candidate_roots.append(ws_dir)

    from . import nas
    for ws_root in candidate_roots:
        if not (ws_root / config.CONFIG_NAME).is_file():
            continue
        ctx = config.load(ws_root)
        if actor:
            ctx._actor = dict(actor)
        try:
            if nas.is_nas(ctx):
                ctx._nas_read_only = False
                nas.refresh_index(ctx, force=True)
                nas.publish_checksums(ctx)
            else:
                experiment.rebuild_index(ctx)
                grouping.hydrate_index(ctx)
            if ws_root == dest_root:
                mode_label = "补回缺失" if mode == "merge" else "覆盖恢复"
                experiment.log_event(
                    ctx, "restore", "",
                    f"从快照 {manifest['id']} {mode_label}（新增 {created}，覆盖 {overwritten}，跳过 {skipped}）",
                )
            rebuilt.append(str(ws_root))
        finally:
            if ctx._db is not None:
                ctx.db.close()

    return {
        "destination": str(dest_root),
        "snapshot": manifest["id"],
        "mode": mode,
        "scope": _manifest_scope(manifest, manifest.get("files", [])),
        "created": created,
        "overwritten": overwritten,
        "skipped": skipped,
        "files": created + overwritten,
        "bytes": written_bytes,
        "rebuilt_workspaces": len(rebuilt),
        "workspaces": _affected_workspace_names(entries, manifest),
    }
