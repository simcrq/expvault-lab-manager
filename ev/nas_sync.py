"""Sync local workspaces and experiments with a mounted NAS expvault library."""
from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import shutil
import time
import uuid
from datetime import datetime
from pathlib import Path

from filelock import FileLock

from . import config, experiment as ex, groups as grouping, journal, nas, steps
from .util import CHUNK, now_iso, read_json, sha256_file, write_json
from .workspaces import CATALOG, CONTAINER, DEFAULT, MARKER, WorkspaceRegistry, normalized_name

SKIP_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
GENERATED_REL = {ex.META_NAME, ex.README_NAME, steps.PREVIEW, "04_notes/日志.md"}
DIRECTIONS = ("push", "both", "pull")
POLICIES = ("newer", "missing_only", "source")


def _status_file(local_root: Path) -> Path:
    return Path(local_root).expanduser().resolve() / ".expvault" / "last-nas-sync.json"


def last_sync_info(local_root: Path) -> dict | None:
    p = _status_file(local_root)
    data = read_json(p, None)
    return data if isinstance(data, dict) else None


def _validate_roots(local_root: Path, nas_root_str: str, *, initialize: bool = False) -> tuple[Path, Path, bool]:
    local_root = Path(local_root).expanduser().resolve()
    if nas.is_nas(local_root):
        raise ValueError("当前打开的是 NAS 实验库，请在本机实验库中执行同步到 NAS")
    nas_root = nas.checked_root(nas_root_str)
    if nas_root == local_root or local_root in nas_root.parents or nas_root in local_root.parents:
        raise ValueError("NAS 目录不能与本机实验库目录重叠")
    if nas_root.exists() and nas.home(nas_root) != nas_root:
        raise ValueError("请选择 NAS 实验库根目录（不要选择子工作空间目录）")

    is_initialized = False
    if nas_root.is_dir() and (nas_root / config.CONFIG_NAME).is_file():
        if nas.is_nas(nas_root):
            nas.assert_available(nas_root)
            is_initialized = True
        elif not initialize:
            raise ValueError("该目录不是已初始化的 NAS 实验库；如要初始化，请勾选「首次初始化为 NAS 实验库」")
    elif not initialize:
        raise ValueError("NAS 实验库未初始化或目录不可访问；请先挂载共享，或勾选「首次初始化为 NAS 实验库」")
    elif not nas_root.exists() and not nas_root.parent.is_dir():
        raise ValueError("NAS 上级目录不可访问，请先在系统中挂载共享目录")
    return local_root, nas_root, is_initialized


def _list_workspaces_safe(root: Path, *, initialized: bool = True) -> list[dict]:
    if not initialized or not root.is_dir() or not (root / config.CONFIG_NAME).is_file():
        return [{"id": DEFAULT, "name": "默认工作空间", "root": str(root), "available": False, "project": "", "operator": "", "created_at": ""}]
    reg = WorkspaceRegistry(root, read_only=True)
    return reg.list()["items"]


def _match_workspaces(local_items: list[dict], nas_items: list[dict], workspace_ids: list[str] | None = None) -> list[dict]:
    """Match local and NAS workspaces by ID first, then by normalized name."""
    nas_by_id = {item["id"]: item for item in nas_items}
    nas_by_name = {normalized_name(item["name"]): item for item in nas_items if item["id"] != DEFAULT}
    used_nas: set[str] = set()
    pairs: list[dict] = []

    for lws in local_items:
        if not lws.get("available"):
            continue
        lid = lws["id"]
        nws = None
        if lid == DEFAULT:
            nws = nas_by_id.get(DEFAULT)
        elif lid in nas_by_id:
            nws = nas_by_id[lid]
        else:
            cand = nas_by_name.get(normalized_name(lws["name"]))
            if cand and cand["id"] not in used_nas:
                nws = cand
        if nws:
            used_nas.add(nws["id"])
        pairs.append({
            "key": lid,
            "name": lws["name"],
            "local": lws,
            "nas": nws,
        })

    for nws in nas_items:
        if nws["id"] in used_nas or not nws.get("available"):
            continue
        pairs.append({
            "key": nws["id"],
            "name": nws["name"],
            "local": None,
            "nas": nws,
        })

    if workspace_ids:
        wanted = set(workspace_ids)
        pairs = [
            p for p in pairs
            if p["key"] in wanted
            or (p["local"] and p["local"]["id"] in wanted)
            or (p["nas"] and p["nas"]["id"] in wanted)
        ]
    return pairs


def _ensure_subworkspace(vault_root: Path, ws_id: str, name: str, *, project: str = "", operator: str = "",
                         created_at: str = "", is_nas_side: bool = False) -> Path:
    """Create a sub-workspace preserving its workspace ID and register it in workspaces.json."""
    vault_root = Path(vault_root).resolve()
    if ws_id == DEFAULT:
        return vault_root
    if not re.fullmatch(r"[a-f0-9]{32}", ws_id):
        raise ValueError("工作空间编号无效")
    container = vault_root / CONTAINER
    folder = container / f"ws-{ws_id}"
    container.mkdir(exist_ok=True)
    if not folder.exists():
        folder.mkdir()
        config.init_repo(folder, operator=operator, project=project or name)
        write_json(folder / ".expvault" / MARKER, {"id": ws_id, "home": "../.."})
        if is_nas_side:
            (folder / ".expvault" / "nas-checksums").mkdir(exist_ok=True)
    elif not (folder / config.CONFIG_NAME).is_file():
        config.init_repo(folder, operator=operator, project=project or name)
        write_json(folder / ".expvault" / MARKER, {"id": ws_id, "home": "../.."})
        if is_nas_side:
            (folder / ".expvault" / "nas-checksums").mkdir(exist_ok=True)

    # Register in vault_root/.expvault/workspaces.json
    state_dir = vault_root / ".expvault"
    state_dir.mkdir(exist_ok=True)
    cat_path = state_dir / CATALOG
    data = read_json(cat_path, None)
    if not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("items"), list):
        data = {"version": 1, "selected": DEFAULT, "items": []}
    if not any(item.get("id") == ws_id for item in data["items"]):
        existing_names = {normalized_name(item.get("name", "")) for item in data["items"]}
        final_name = name.strip() or f"工作空间-{ws_id[:6]}"
        if normalized_name(final_name) in existing_names:
            final_name = f"{final_name} ({ws_id[:6]})"
        data["items"].append({
            "id": ws_id,
            "name": final_name[:80],
            "created_at": created_at or now_iso(),
        })
        write_json(cat_path, data)
    return folder


def _scan_experiments(ws_root: Path, *, is_nas_side: bool = False) -> dict[str, dict]:
    """Scan all experiments inside a workspace directory and collect file stats + cached hashes."""
    ws_root = Path(ws_root).resolve()
    if not ws_root.is_dir() or not (ws_root / config.CONFIG_NAME).is_file():
        return {}
    ctx = config.load(ws_root)
    if is_nas_side:
        ctx._nas_read_only = True
    out: dict[str, dict] = {}
    try:
        # Load cached file hashes from DB (for local) or nas-checksums (for NAS)
        db_hashes: dict[tuple[str, str], tuple[int, float, str]] = {}
        if not is_nas_side:
            try:
                for rec in ctx.db.all_experiments():
                    for f in ctx.db.files_of(rec["id"], include_missing=False):
                        if f.get("sha256"):
                            db_hashes[(rec["id"], f["relpath"])] = (int(f["size"]), float(f["mtime"]), f["sha256"])
            except Exception:
                pass

        for mp in ex.find_meta_files(ctx):
            if mp.is_symlink():
                continue
            folder = mp.parent
            meta = ex.load_meta(folder)
            if not meta or not isinstance(meta.get("id"), str):
                continue
            exp_id = meta["id"]
            rel_folder = folder.relative_to(ctx.data_dir).as_posix()
            nas_summary = {}
            if is_nas_side:
                sp = ws_root / ".expvault" / "nas-checksums" / f"{exp_id}.json"
                raw = read_json(sp, {}) or {}
                if isinstance(raw.get("files"), dict):
                    nas_summary = raw["files"]

            files: dict[str, dict] = {}
            for cur, dirs, names in os.walk(folder, followlinks=False):
                dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ("__pycache__",) and not (Path(cur) / d).is_symlink()]
                for fn in names:
                    if fn in SKIP_NAMES or fn.startswith("~$") or fn.endswith((".tmp", ".part")):
                        continue
                    fp = Path(cur) / fn
                    if fp.is_symlink() or not fp.is_file():
                        continue
                    rel = fp.relative_to(folder).as_posix()
                    if rel in GENERATED_REL:
                        continue
                    st = fp.stat()
                    digest = ""
                    if is_nas_side:
                        cached = nas_summary.get(rel)
                        if (isinstance(cached, dict) and cached.get("size") == st.st_size
                                and isinstance(cached.get("mtime"), (int, float))
                                and abs(cached["mtime"] - st.st_mtime) < 2
                                and re.fullmatch(r"[a-f0-9]{64}", str(cached.get("sha256", "")))):
                            digest = cached["sha256"]
                    else:
                        hit = db_hashes.get((exp_id, rel))
                        if hit and hit[0] == st.st_size and abs(hit[1] - st.st_mtime) < 2:
                            digest = hit[2]
                    files[rel] = {
                        "path": fp,
                        "size": int(st.st_size),
                        "mtime": float(st.st_mtime),
                        "sha256": digest,
                    }

            match_key = meta.get("sync_id") or exp_id
            out[match_key] = {
                "key": match_key,
                "id": exp_id,
                "title": meta.get("title") or exp_id,
                "folder": folder,
                "rel_folder": rel_folder,
                "meta": meta,
                "updated_at": meta.get("updated_at") or meta.get("created_at") or "",
                "files": files,
            }
    finally:
        if ctx._db is not None:
            ctx.db.close()
    return out


def _file_sha256(entry: dict) -> str:
    if not entry.get("sha256"):
        entry["sha256"] = sha256_file(entry["path"])
    return entry["sha256"]


def _files_same(a: dict, b: dict) -> bool:
    if a["size"] != b["size"]:
        return False
    if a.get("sha256") and b.get("sha256"):
        return a["sha256"] == b["sha256"]
    if abs(a["mtime"] - b["mtime"]) < 1.5 and a["size"] > 0:
        # Still verify hash for small files; for identical size+mtime large files check hash only if needed
        if a["size"] <= 2 * 1024**2:
            return _file_sha256(a) == _file_sha256(b)
        return True
    return _file_sha256(a) == _file_sha256(b)


def _semantic_meta(meta: dict) -> dict:
    m = copy.deepcopy(meta)
    for k in ("updated_at", "folder", "history"):
        m.pop(k, None)
    return m


def _merge_meta(src_meta: dict, dst_meta: dict, *, policy: str = "newer") -> tuple[dict, bool]:
    """Merge two meta.json dicts cleanly. Returns (merged_meta, changed_relative_to_dst)."""
    if policy == "missing_only":
        return copy.deepcopy(dst_meta), False
    if policy == "source":
        if _semantic_meta(src_meta) == _semantic_meta(dst_meta):
            return copy.deepcopy(dst_meta), False
        merged = copy.deepcopy(src_meta)
        merged["id"] = dst_meta.get("id", src_meta.get("id"))
        return merged, True

    # Smart merge ("newer")
    if _semantic_meta(src_meta) == _semantic_meta(dst_meta):
        return copy.deepcopy(dst_meta), False

    src_ts = str(src_meta.get("updated_at") or src_meta.get("created_at") or "")
    dst_ts = str(dst_meta.get("updated_at") or dst_meta.get("created_at") or "")
    src_newer = src_ts >= dst_ts

    base = copy.deepcopy(src_meta if src_newer else dst_meta)
    other = dst_meta if src_newer else src_meta

    # Preserve target ID if present
    if dst_meta.get("id"):
        base["id"] = dst_meta["id"]

    # Union tags and groups
    tags = list(dict.fromkeys([*(base.get("tags") or []), *(other.get("tags") or [])]))
    if tags:
        base["tags"] = tags
    groups = list(dict.fromkeys([*(base.get("groups") or []), *(other.get("groups") or [])]))
    if groups:
        base["groups"] = groups

    # Merge params (newer wins on conflict, keep unique keys from other)
    merged_params = dict(other.get("params") or {})
    merged_params.update(base.get("params") or {})
    base["params"] = merged_params

    # Merge file_tags (union per file)
    ft: dict[str, list[str]] = {}
    for d in (other.get("file_tags") or {}, base.get("file_tags") or {}):
        if isinstance(d, dict):
            for k, v in d.items():
                ft[k] = list(dict.fromkeys([*(ft.get(k, [])), *(v if isinstance(v, list) else [])]))
    if ft:
        base["file_tags"] = ft

    # Merge process_conditions by id (newer updated_at wins; keep conditions unique to each side)
    conds_by_id: dict[str, dict] = {}
    cond_order: list[str] = []
    for src_list in (base.get("process_conditions") or [], other.get("process_conditions") or []):
        for c in src_list:
            if not isinstance(c, dict) or not c.get("id"):
                continue
            cid = c["id"]
            if cid not in conds_by_id:
                conds_by_id[cid] = copy.deepcopy(c)
                cond_order.append(cid)
            else:
                cur_c = conds_by_id[cid]
                if str(c.get("updated_at", "")) > str(cur_c.get("updated_at", "")):
                    conds_by_id[cid] = copy.deepcopy(c)
    if cond_order:
        base["process_conditions"] = [conds_by_id[cid] for cid in cond_order]

    # Merge steps by sync_id or number
    step_map: dict[str, dict] = {}
    for s in [*(other.get("steps") or []), *(base.get("steps") or [])]:
        if isinstance(s, dict):
            k = str(s.get("sync_id") or s.get("number") or uuid.uuid4().hex)
            if k not in step_map or str(s.get("updated_at") or s.get("created_at") or "") >= str(step_map[k].get("updated_at") or step_map[k].get("created_at") or ""):
                step_map[k] = copy.deepcopy(s)
    if step_map:
        merged_steps = sorted(step_map.values(), key=lambda s: (int(s.get("number", 0)), str(s.get("created_at", ""))))
        for idx, s in enumerate(merged_steps, start=1):
            s["number"] = idx
        base["steps"] = merged_steps

    # Merge journal_entries by id
    jmap: dict[str, dict] = {}
    for entry in [*(other.get("journal_entries") or []), *(base.get("journal_entries") or [])]:
        if isinstance(entry, dict) and entry.get("id"):
            jmap[entry["id"]] = copy.deepcopy(entry)
    if jmap:
        base["journal_entries"] = sorted(jmap.values(), key=lambda e: str(e.get("created_at", "")))

    # Merge history (deduplicated by ts+action+detail)
    hist_seen = set()
    hist = []
    for h in [*(other.get("history") or []), *(base.get("history") or [])]:
        if isinstance(h, dict):
            sig = (h.get("ts", ""), h.get("action", ""), h.get("detail", ""))
            if sig not in hist_seen:
                hist_seen.add(sig)
                hist.append(copy.deepcopy(h))
    hist.sort(key=lambda h: str(h.get("ts", "")))
    if hist:
        base["history"] = hist[-200:]

    base["updated_at"] = max(src_ts, dst_ts) or now_iso()
    changed = _semantic_meta(base) != _semantic_meta(dst_meta)
    return base, changed


def _copy_atomic(src: Path, dst: Path, *, cancel=None) -> int:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(f".{dst.name}.sync-{uuid.uuid4().hex[:8]}.part")
    written = 0
    try:
        with src.open("rb") as r, tmp.open("xb") as w:
            st = os.fstat(r.fileno())
            while block := r.read(CHUNK):
                if cancel and cancel.is_set():
                    raise InterruptedError("同步已取消")
                w.write(block)
                written += len(block)
            w.flush()
            os.fsync(w.fileno())
        os.utime(tmp, ns=(st.st_atime_ns, st.st_mtime_ns))
        os.replace(tmp, dst)
        return written
    finally:
        tmp.unlink(missing_ok=True)


def _conflict_path(dst: Path) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return dst.with_name(f"{dst.stem}.nas-conflict-{stamp}{dst.suffix}")


def _plan_transfer(src_exps: dict[str, dict], dst_exps: dict[str, dict], *,
                   policy: str, is_both: bool, exp_ids: set[str] | None = None) -> dict:
    """Compute file/experiment operations from src -> dst."""
    to_create = []
    to_update = []
    files_to_copy = 0
    bytes_to_copy = 0
    files_skipped = 0

    dst_by_id = {e["id"]: e for e in dst_exps.values()}

    for key, sexp in src_exps.items():
        if exp_ids and sexp["id"] not in exp_ids:
            continue
        dexp = dst_exps.get(key) or dst_by_id.get(sexp["id"])
        if dexp is None:
            fcount = len(sexp["files"])
            fbytes = sum(f["size"] for f in sexp["files"].values())
            to_create.append({
                "src": sexp,
                "id": sexp["id"],
                "title": sexp["title"],
                "files": fcount,
                "bytes": fbytes,
            })
            files_to_copy += fcount
            bytes_to_copy += fbytes
            continue

        file_ops = []
        for rel, sf in sexp["files"].items():
            df = dexp["files"].get(rel)
            if df is None:
                file_ops.append(("copy", rel, sf, None))
                files_to_copy += 1
                bytes_to_copy += sf["size"]
            elif _files_same(sf, df):
                files_skipped += 1
            elif policy == "missing_only":
                files_skipped += 1
            elif policy == "source":
                file_ops.append(("overwrite", rel, sf, df))
                files_to_copy += 1
                bytes_to_copy += sf["size"]
            else:
                # policy == "newer"
                if sf["mtime"] > df["mtime"] + 1.0:
                    op = "conflict_overwrite" if is_both else "overwrite"
                    file_ops.append((op, rel, sf, df))
                    files_to_copy += 1
                    bytes_to_copy += sf["size"]
                else:
                    files_skipped += 1

        merged_meta, meta_changed = _merge_meta(sexp["meta"], dexp["meta"], policy=policy)
        if file_ops or meta_changed:
            to_update.append({
                "src": sexp,
                "dst": dexp,
                "id": sexp["id"],
                "title": sexp["title"],
                "file_ops": file_ops,
                "merged_meta": merged_meta if meta_changed else None,
                "files_changed": len(file_ops),
                "bytes_changed": sum(op[2]["size"] for op in file_ops),
            })

    return {
        "create": to_create,
        "update": to_update,
        "files_to_copy": files_to_copy,
        "bytes_to_copy": bytes_to_copy,
        "files_skipped": files_skipped,
    }


def _sync_issues_file(src_root: Path, dst_root: Path):
    src = src_root / "问题记录.jsonl"
    if not src.is_file():
        return
    dst = dst_root / "问题记录.jsonl"
    seen = set()
    lines = []
    for p in (dst, src):
        if p.is_file():
            for raw in p.read_text(encoding="utf-8", errors="replace").splitlines():
                s = raw.strip()
                if s and s not in seen:
                    seen.add(s)
                    lines.append(s)
    if lines:
        dst.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _write_journal_file(dst_folder: Path, merged_meta: dict, src_folder: Path | None = None):
    """Ensure 04_notes/日志.md includes all merged journal_entries without losing legacy text."""
    dst_note = dst_folder / "04_notes" / "日志.md"
    src_note = (src_folder / "04_notes" / "日志.md") if src_folder else None
    if not dst_note.exists() and src_note and src_note.is_file():
        dst_note.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_note, dst_note)
    entries = merged_meta.get("journal_entries") or []
    if not entries:
        return
    existing = dst_note.read_text(encoding="utf-8", errors="replace") if dst_note.is_file() else ""
    appended = False
    for entry in entries:
        block = journal.block(entry)
        if block not in existing:
            if existing and not existing.endswith("\n"):
                existing += "\n"
            existing += block
            appended = True
    if appended or not dst_note.exists():
        dst_note.parent.mkdir(parents=True, exist_ok=True)
        dst_note.write_text(existing, encoding="utf-8")


def preview_sync(
    local_root: Path,
    nas_root_str: str,
    *,
    direction: str = "push",
    workspace_ids: list[str] | None = None,
    exp_ids: list[str] | None = None,
    overwrite_policy: str = "newer",
    initialize: bool = False,
) -> dict:
    """只读预览本机与 NAS 之间将要同步的工作空间、实验和文件数量。"""
    if direction not in DIRECTIONS:
        raise ValueError("同步方向无效，请选择推送到 NAS、双向同步或从 NAS 拉取")
    if overwrite_policy not in POLICIES:
        raise ValueError("冲突处理策略无效")

    local_root, nas_root, is_init = _validate_roots(local_root, nas_root_str, initialize=initialize)
    local_ws = _list_workspaces_safe(local_root, initialized=True)
    nas_ws = _list_workspaces_safe(nas_root, initialized=is_init)
    pairs = _match_workspaces(local_ws, nas_ws, workspace_ids)
    exp_filter = set(exp_ids) if exp_ids else None

    ws_create_nas = []
    ws_create_local = []
    exps_to_nas = []
    exps_to_local = []
    files_to_nas = 0
    bytes_to_nas = 0
    files_to_local = 0
    bytes_to_local = 0
    files_skipped = 0

    for pair in pairs:
        lws, nws = pair["local"], pair["nas"]
        lexps = _scan_experiments(Path(lws["root"]), is_nas_side=False) if lws else {}
        nexps = _scan_experiments(Path(nws["root"]), is_nas_side=True) if (nws and nws.get("available")) else {}

        if direction in ("push", "both") and lws:
            if not nws or not nws.get("available"):
                if lws["id"] != DEFAULT:
                    ws_create_nas.append({"id": lws["id"], "name": lws["name"]})
            plan = _plan_transfer(lexps, nexps, policy=overwrite_policy, is_both=(direction == "both"), exp_ids=exp_filter)
            files_to_nas += plan["files_to_copy"]
            bytes_to_nas += plan["bytes_to_copy"]
            files_skipped += plan["files_skipped"]
            for item in plan["create"]:
                exps_to_nas.append({"workspace": pair["name"], "id": item["id"], "title": item["title"], "action": "create", "files": item["files"], "bytes": item["bytes"]})
            for item in plan["update"]:
                exps_to_nas.append({"workspace": pair["name"], "id": item["id"], "title": item["title"], "action": "update", "files": item["files_changed"], "bytes": item["bytes_changed"]})

        if direction in ("pull", "both") and nws and nws.get("available"):
            if not lws:
                if nws["id"] != DEFAULT:
                    ws_create_local.append({"id": nws["id"], "name": nws["name"]})
            plan = _plan_transfer(nexps, lexps, policy=overwrite_policy, is_both=(direction == "both"), exp_ids=exp_filter)
            files_to_local += plan["files_to_copy"]
            bytes_to_local += plan["bytes_to_copy"]
            files_skipped += plan["files_skipped"]
            for item in plan["create"]:
                exps_to_local.append({"workspace": pair["name"], "id": item["id"], "title": item["title"], "action": "create", "files": item["files"], "bytes": item["bytes"]})
            for item in plan["update"]:
                exps_to_local.append({"workspace": pair["name"], "id": item["id"], "title": item["title"], "action": "update", "files": item["files_changed"], "bytes": item["bytes_changed"]})

    writer_owner = nas.WriterLease.owner(nas_root) if is_init else {}
    own_lease = nas.writer(nas_root) if is_init else None
    nas_writer_busy = bool(writer_owner and not own_lease)

    return {
        "local_root": str(local_root),
        "nas_root": str(nas_root),
        "nas_initialized": is_init,
        "will_initialize": not is_init and initialize,
        "nas_writer_busy": nas_writer_busy,
        "nas_writer_owner": writer_owner if nas_writer_busy else None,
        "direction": direction,
        "overwrite_policy": overwrite_policy,
        "workspaces_matched": len(pairs),
        "workspaces_to_create_nas": ws_create_nas,
        "workspaces_to_create_local": ws_create_local,
        "experiments_to_nas": exps_to_nas[:50],
        "experiments_to_nas_count": len(exps_to_nas),
        "experiments_to_local": exps_to_local[:50],
        "experiments_to_local_count": len(exps_to_local),
        "files_to_nas": files_to_nas,
        "bytes_to_nas": bytes_to_nas,
        "files_to_local": files_to_local,
        "bytes_to_local": bytes_to_local,
        "files_skipped": files_skipped,
        "total_changes": len(ws_create_nas) + len(ws_create_local) + len(exps_to_nas) + len(exps_to_local),
    }


def run_sync(
    local_root: Path,
    nas_root_str: str,
    *,
    direction: str = "push",
    workspace_ids: list[str] | None = None,
    exp_ids: list[str] | None = None,
    overwrite_policy: str = "newer",
    initialize: bool = False,
    name: str = "",
    progress=None,
    cancel=None,
    actor: dict | None = None,
) -> dict:
    """执行本机与 NAS 实验库的工作空间与实验同步。"""
    if direction not in DIRECTIONS:
        raise ValueError("同步方向无效")
    if overwrite_policy not in POLICIES:
        raise ValueError("冲突处理策略无效")

    local_root, nas_root, is_init = _validate_roots(local_root, nas_root_str, initialize=initialize)
    local_cfg = read_json(local_root / config.CONFIG_NAME, {}) or {}
    if not is_init:
        if not initialize:
            raise ValueError("NAS 实验库尚未初始化")
        if progress:
            progress(2, 100, "正在初始化 NAS 实验库…")
        nas.initialize(nas_root, project=name.strip() or local_cfg.get("project") or "NAS 实验库",
                       operator=local_cfg.get("operator", ""))

    # Acquire NAS writer lease when writing to NAS (push / both); viewer check when pull-only.
    nas_mode = "writer" if direction in ("push", "both") else "viewer"
    exp_filter = set(exp_ids) if exp_ids else None

    stats = {
        "local_root": str(local_root),
        "nas_root": str(nas_root),
        "direction": direction,
        "overwrite_policy": overwrite_policy,
        "workspaces_created_nas": 0,
        "workspaces_created_local": 0,
        "experiments_pushed": 0,
        "experiments_pulled": 0,
        "files_copied_nas": 0,
        "bytes_copied_nas": 0,
        "files_copied_local": 0,
        "bytes_copied_local": 0,
        "conflicts_saved": 0,
        "files_skipped": 0,
        "synced_at": now_iso(),
    }

    with nas.access(nas_root, nas_mode):
        local_ws = _list_workspaces_safe(local_root, initialized=True)
        nas_ws = _list_workspaces_safe(nas_root, initialized=True)
        pairs = _match_workspaces(local_ws, nas_ws, workspace_ids)

        # Phase 1: Ensure needed workspaces exist and plan all transfers
        if progress:
            progress(5, 100, "正在扫描工作空间与实验差异…")

        plans = []
        total_bytes = 0
        for pair in pairs:
            if cancel and cancel.is_set():
                raise InterruptedError("同步已取消")
            lws, nws = pair["local"], pair["nas"]

            l_root = Path(lws["root"]).resolve() if lws else None
            n_root = Path(nws["root"]).resolve() if (nws and nws.get("available")) else None

            if direction in ("push", "both") and lws and not n_root:
                n_root = _ensure_subworkspace(
                    nas_root, lws["id"], lws["name"],
                    project=lws.get("project", ""), operator=lws.get("operator", ""),
                    created_at=lws.get("created_at", ""), is_nas_side=True,
                )
                if lws["id"] != DEFAULT:
                    stats["workspaces_created_nas"] += 1

            if direction in ("pull", "both") and nws and nws.get("available") and not l_root:
                l_root = _ensure_subworkspace(
                    local_root, nws["id"], nws["name"],
                    project=nws.get("project", ""), operator=nws.get("operator", ""),
                    created_at=nws.get("created_at", ""), is_nas_side=False,
                )
                if nws["id"] != DEFAULT:
                    stats["workspaces_created_local"] += 1

            lexps = _scan_experiments(l_root, is_nas_side=False) if l_root else {}
            nexps = _scan_experiments(n_root, is_nas_side=True) if n_root else {}

            push_plan = None
            pull_plan = None
            if direction in ("push", "both") and l_root and n_root:
                push_plan = _plan_transfer(lexps, nexps, policy=overwrite_policy, is_both=(direction == "both"), exp_ids=exp_filter)
                total_bytes += push_plan["bytes_to_copy"]
                stats["files_skipped"] += push_plan["files_skipped"]
            if direction in ("pull", "both") and l_root and n_root:
                pull_plan = _plan_transfer(nexps, lexps, policy=overwrite_policy, is_both=(direction == "both"), exp_ids=exp_filter)
                total_bytes += pull_plan["bytes_to_copy"]
                stats["files_skipped"] += pull_plan["files_skipped"]

            plans.append((pair["name"], l_root, n_root, push_plan, pull_plan))

        done_bytes = 0
        report_at = 0.0

        def _tick(delta: int, msg: str):
            nonlocal done_bytes, report_at
            done_bytes += delta
            if progress and time.monotonic() >= report_at:
                pct = 10 + int(80 * done_bytes / max(total_bytes, 1)) if total_bytes else 50
                progress(min(92, pct), 100, msg)
                report_at = time.monotonic() + 0.3

        def _apply_plan(ws_name: str, dst_root: Path, plan: dict, *, to_nas: bool):
            dst_ctx = config.load(dst_root)
            if to_nas:
                dst_ctx._nas_read_only = False
            if actor:
                dst_ctx._actor = dict(actor)
            touched = False
            try:
                lock_path = dst_ctx.meta_dir / "harness.lock"
                lock_path.parent.mkdir(parents=True, exist_ok=True)
                with FileLock(str(lock_path), timeout=10):
                    # 1. Create new experiments
                    for item in plan["create"]:
                        if cancel and cancel.is_set():
                            raise InterruptedError("同步已取消")
                        sexp = item["src"]
                        dst_folder = dst_ctx.data_dir / sexp["rel_folder"]
                        if dst_folder.exists() and (dst_folder / ex.META_NAME).exists():
                            # Avoid collision if folder path taken by different experiment
                            dst_folder = dst_ctx.data_dir / f"{sexp['rel_folder']}-{uuid.uuid4().hex[:6]}"
                        dst_folder.mkdir(parents=True, exist_ok=True)
                        for sub, _label, _role in dst_ctx.structure():
                            (dst_folder / sub).mkdir(parents=True, exist_ok=True)
                        for rel, sf in sexp["files"].items():
                            _tick(0, f"正在同步 {ws_name} / {sexp['id']} · {rel}")
                            written = _copy_atomic(sf["path"], dst_folder / rel, cancel=cancel)
                            _tick(written, f"正在同步 {ws_name} / {sexp['id']} · {rel}")
                            if to_nas:
                                stats["files_copied_nas"] += 1
                                stats["bytes_copied_nas"] += written
                            else:
                                stats["files_copied_local"] += 1
                                stats["bytes_copied_local"] += written
                        new_meta = copy.deepcopy(sexp["meta"])
                        new_meta["folder"] = dst_folder.relative_to(dst_root).as_posix()
                        ex.save_meta(dst_folder, new_meta)
                        _write_journal_file(dst_folder, new_meta, sexp["folder"])
                        ex.write_readme(dst_ctx, new_meta, None, folder=dst_folder)
                        if to_nas:
                            stats["experiments_pushed"] += 1
                        else:
                            stats["experiments_pulled"] += 1
                        touched = True

                    # 2. Update existing experiments
                    for item in plan["update"]:
                        if cancel and cancel.is_set():
                            raise InterruptedError("同步已取消")
                        sexp = item["src"]
                        dexp = item["dst"]
                        dst_folder = dexp["folder"]
                        for op, rel, sf, _df in item["file_ops"]:
                            _tick(0, f"正在更新 {ws_name} / {sexp['id']} · {rel}")
                            target_file = dst_folder / rel
                            if op == "conflict_overwrite" and target_file.is_file():
                                backup_copy = _conflict_path(target_file)
                                shutil.copy2(target_file, backup_copy)
                                stats["conflicts_saved"] += 1
                            written = _copy_atomic(sf["path"], target_file, cancel=cancel)
                            _tick(written, f"正在更新 {ws_name} / {sexp['id']} · {rel}")
                            if to_nas:
                                stats["files_copied_nas"] += 1
                                stats["bytes_copied_nas"] += written
                            else:
                                stats["files_copied_local"] += 1
                                stats["bytes_copied_local"] += written
                        if item["merged_meta"] is not None:
                            merged = item["merged_meta"]
                            merged["folder"] = dst_folder.relative_to(dst_root).as_posix()
                            ex.save_meta(dst_folder, merged)
                            _write_journal_file(dst_folder, merged, sexp["folder"])
                            ex.write_readme(dst_ctx, merged, None, folder=dst_folder)
                        if to_nas:
                            stats["experiments_pushed"] += 1
                        else:
                            stats["experiments_pulled"] += 1
                        touched = True

                    if touched:
                        if to_nas:
                            dst_ctx.db
                            nas.refresh_index(dst_ctx, force=True)
                            nas.publish_checksums(dst_ctx)
                        else:
                            ex.rebuild_index(dst_ctx)
                            grouping.hydrate_index(dst_ctx)
            finally:
                if dst_ctx._db is not None:
                    dst_ctx.db.close()

        # Phase 2: Execute planned transfers
        for ws_name, l_root, n_root, push_plan, pull_plan in plans:
            if push_plan and (push_plan["create"] or push_plan["update"]):
                _apply_plan(ws_name, n_root, push_plan, to_nas=True)
                _sync_issues_file(l_root, n_root)
            if pull_plan and (pull_plan["create"] or pull_plan["update"]):
                _apply_plan(ws_name, l_root, pull_plan, to_nas=False)
                _sync_issues_file(n_root, l_root)

        if progress:
            progress(96, 100, "正在更新连接与同步记录…")

        # Remember NAS connection on this computer
        try:
            from .nas_libraries import Connections
            Connections().remember(nas_root, "writer" if direction in ("push", "both") else "viewer", name=name)
        except Exception:
            pass

        # Save last sync summary & log event on local vault root
        write_json(_status_file(local_root), stats)
        root_ctx = config.load(local_root)
        if actor:
            root_ctx._actor = dict(actor)
        try:
            dir_cn = {"push": "推送到 NAS", "both": "双向同步 NAS", "pull": "从 NAS 拉取"}[direction]
            ex.log_event(
                root_ctx, "nas_sync", "",
                f"{dir_cn}（{nas_root.name}）：推送 {stats['experiments_pushed']} 个实验/{stats['files_copied_nas']} 文件，拉取 {stats['experiments_pulled']} 个实验/{stats['files_copied_local']} 文件",
            )
        finally:
            if root_ctx._db is not None:
                root_ctx.db.close()

    return stats
