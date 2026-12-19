"""网页管理业务：明确操作、后台任务、上传暂存和可恢复的操作结果。"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import threading
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path, PurePosixPath, PureWindowsPath

from contextlib import ExitStack, contextmanager
from filelock import FileLock, Timeout
from jsonschema import Draft202012Validator, FormatChecker

from . import backup, config, experiment as ex, report, steps, references, journal, templates, nas, nas_sync, web_backups, groups as grouping, conditions as proc_conditions
from .workspaces import WorkspaceRegistry
from .file_tags import normalize_tags
from .importer import ImportItem, file_kind, import_items, portable_name, set_file_tags
from .rich_text import search_text
from .measurements import GROUPS_SCHEMA, normalize as normalize_measurements
from .conditions import CONDITIONS_SCHEMA, CONDITION_STATUSES, KV_MAP as COND_KV_MAP, ASSET as COND_ASSET
from .ui import Console
from .util import now_iso, read_json, sha256_file, write_json


class WebError(Exception):
    def __init__(self, message, *, status=400, code="INVALID_ARGUMENTS", data=None):
        super().__init__(message)
        self.status, self.code, self.data = status, code, data


def obj(properties, required=()):
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


TEXT = {"type": "string", "maxLength": 100000}
SHORT = {"type": "string", "maxLength": 256}
ID = {"type": "string", "minLength": 1, "maxLength": 128}
LABELS = {"type": "array", "items": {"type": "string", "minLength": 1, "maxLength": 80}, "maxItems": 50, "uniqueItems": True}
PATHS = {"type": "array", "items": {"type": "string", "minLength": 1, "maxLength": 4096}, "minItems": 1, "maxItems": 500, "uniqueItems": True}
UPLOADS = {"type": "array", "items": {"type": "string", "pattern": "^[a-f0-9]{32}$"}, "maxItems": 100, "uniqueItems": True}
FIELDS = {name: TEXT for name in ("project", "operator", "device", "batch", "category", "notes", "purpose", "conditions")}
FIELDS.update(measurement_groups=GROUPS_SCHEMA, process_conditions=CONDITIONS_SCHEMA,
              title={**SHORT, "minLength": 1, "pattern": r"\S"}, date={"type": "string", "format": "date"},
              status={"enum": ["planned", "running", "done", "aborted"]}, tags=LABELS,
              groups=grouping.GROUPS_SCHEMA,
              params={"type": "object", "maxProperties": 200, "propertyNames": {"minLength": 1, "maxLength": 128},
                      "additionalProperties": {"type": ["string", "number", "boolean", "null"], "maxLength": 2000}})
COND_ID = {"type": "string", "pattern": "^[a-f0-9]{32}$"}
COND_ASSETS = {"type": "array", "maxItems": 50, "items": COND_ASSET}
COND_PAYLOAD = {
    "id": COND_ID,
    "name": {**SHORT, "minLength": 1, "maxLength": 160, "pattern": r"\S"},
    "sample": {"type": "string", "maxLength": 128},
    "status": {"enum": list(CONDITION_STATUSES)},
    "params": COND_KV_MAP,
    "metrics": COND_KV_MAP,
    "note": {"type": "string", "maxLength": 10000},
    "images": COND_ASSETS,
    "files": COND_ASSETS,
}
EXPERIMENT = {"exp_id": ID}
BACKUP_PATH = {"type": "string", "minLength": 1, "maxLength": 4096}
BACKUP_RESTORE = {"target": SHORT, "directory": BACKUP_PATH, "snapshot": ID, "contains": {**SHORT, "maxLength": 4096},
                  "workspace_id": SHORT, "destination": BACKUP_PATH}
BACKUP_RESTORE_INPLACE = {"target": SHORT, "directory": BACKUP_PATH, "snapshot": ID,
                          "contains": {**SHORT, "maxLength": 4096}, "workspace_id": SHORT,
                          "mode": {"enum": ["merge", "overwrite"]}, "confirmation": SHORT}
NAS_SYNC = {
    "connection_id": SHORT,
    "nas_root": BACKUP_PATH,
    "name": SHORT,
    "initialize": {"type": "boolean"},
    "direction": {"enum": ["push", "both", "pull"]},
    "overwrite_policy": {"enum": ["newer", "missing_only", "source"]},
    "workspace_ids": {"type": "array", "maxItems": 200, "items": SHORT},
    "exp_ids": {"type": "array", "maxItems": 500, "items": ID},
}
REVISION = {"expected_revision": {"type": "string", "pattern": "^[a-f0-9]{64}$"}}
REFERENCES = {"type":"array", "maxItems":100, "uniqueItems":True,
              "items":obj({"exp_id":ID, "path":{**SHORT, "maxLength":4096, "minLength":1}}, ["exp_id", "path"])}
STEP = {**EXPERIMENT, "title": SHORT, "text": TEXT, "upload_ids": UPLOADS,
        "image_paths": {**PATHS, "minItems": 0}, "references":REFERENCES, **REVISION}
TEMPLATE_FIELDS = {key:value for key,value in FIELDS.items() if key != "measurement_groups"}
TEMPLATE_FIELDS["status"] = {"enum":["planned","running"]}
TEMPLATE_OPTIONS = {**EXPERIMENT, **REVISION,"copy_instruments":{"type":"boolean"},"copy_notes":{"type":"boolean"}}
SCHEMAS = {
    "experiments.create": obj(FIELDS, ["title"]),
    "experiments.update": obj({**EXPERIMENT, **REVISION, "changes": {**obj({**FIELDS, "results": TEXT, "conclusion": TEXT}), "minProperties": 1}}, ["exp_id", "changes"]),
    "experiments.archive": obj({**EXPERIMENT, **REVISION, "archived": {"type": "boolean"}}, ["exp_id", "archived"]),
    "experiments.bulk_archive": obj({"exp_ids": {"type": "array", "minItems": 1, "maxItems": 200, "uniqueItems": True, "items": ID}, "archived": {"type": "boolean"}}, ["exp_ids", "archived"]),
    "experiments.transfer": obj({"exp_ids": {"type": "array", "minItems": 1, "maxItems": 200, "uniqueItems": True, "items": ID}, "target_workspace_id": {**SHORT, "minLength": 1}}, ["exp_ids", "target_workspace_id"]),
    "experiments.delete": obj({**EXPERIMENT, **REVISION, "confirmation": {"const": "DELETE"}}, ["exp_id", "confirmation"]),
    "experiments.duplicate": obj({**TEMPLATE_OPTIONS,"changes":obj(TEMPLATE_FIELDS)},["exp_id"]),
    "experiments.batch": obj({**TEMPLATE_OPTIONS,"variants":{"type":"array","minItems":1,"maxItems":100,"items":obj(TEMPLATE_FIELDS,["title"]) }},["exp_id","variants"]),
    "experiments.groups": obj({"exp_ids":{"type":"array","minItems":1,"maxItems":200,"uniqueItems":True,"items":ID},"groups":{**grouping.GROUPS_SCHEMA,"minItems":1},"mode":{"enum":["add","remove"]}},["exp_ids","groups","mode"]),
    "groups.rename": obj({"name":{**SHORT,"maxLength":80,"minLength":1},"new_name":{**SHORT,"maxLength":80,"minLength":1}},["name","new_name"]),
    "groups.dissolve": obj({"name":{**SHORT,"maxLength":80,"minLength":1}},["name"]),
    "notes.add": obj({**EXPERIMENT, "text": {**TEXT, "minLength": 1, "pattern": r"\S"}, "author": SHORT, "references":REFERENCES, **REVISION}, ["exp_id", "text"]),
    "notes.references": obj({**EXPERIMENT, "note_id":{"type":"string", "pattern":"^[a-f0-9]{32}$"}, "references":REFERENCES, **REVISION}, ["exp_id", "note_id", "references"]),
    "steps.add": obj(STEP, ["exp_id"]),
    "steps.update": obj({**STEP, "number": {"type": "integer", "minimum": 1}, "clear_images": {"type": "boolean"}}, ["exp_id", "number"]),
    "files.tags": obj({**EXPERIMENT, **REVISION, "paths": PATHS, "tags": LABELS, "merge": {"type": "boolean"}}, ["exp_id", "paths", "tags"]),
    "files.export": obj({**EXPERIMENT, "paths": PATHS}, ["exp_id", "paths"]),
    "files.import": obj({**EXPERIMENT, "upload_ids": {**UPLOADS, "minItems": 1}, "role": {"enum": ["auto", "raw", "processed", "figure", "note", "other"]},
                         "deduplicate": {"type": "boolean"}, "tags": LABELS,
                         "file_tags": {"type": "object", "maxProperties": 100, "propertyNames": {"pattern": "^[a-f0-9]{32}$"}, "additionalProperties": LABELS},
                         "file_names": {"type": "object", "maxProperties": 100, "propertyNames": {"pattern": "^[a-f0-9]{32}$"}, "additionalProperties": {"type": "string", "minLength": 1, "maxLength": 255}}}, ["exp_id", "upload_ids"]),
    "files.remove": obj({**EXPERIMENT, **REVISION, "paths": PATHS, "confirmation": {"const": "DELETE"}}, ["exp_id", "paths", "confirmation"]),
    "experiments.scan": obj(EXPERIMENT, ["exp_id"]),
    "experiments.verify": obj(EXPERIMENT, ["exp_id"]),
    "backup.create": obj({"target": {**SHORT, "minLength": 1}, "scope": {"enum": ["vault", "workspace"]},
                          "workspace_ids": {"type": "array", "minItems": 1, "maxItems": 200, "uniqueItems": True, "items": SHORT}}, ["target"]),
    "backup.restore": obj(BACKUP_RESTORE, ["snapshot", "destination"]),
    "backup.restore_inplace": obj(BACKUP_RESTORE_INPLACE, ["snapshot", "mode"]),
    "nas.sync": obj(NAS_SYNC, ["direction"]),
    "reports.export": obj({"format": {"enum": ["html", "xlsx"]}}, ["format"]),
    "uploads.discard": obj({**EXPERIMENT, "upload_ids": {**UPLOADS, "minItems": 1}}, ["exp_id", "upload_ids"]),
    "conditions.save": obj({**EXPERIMENT, **REVISION, **COND_PAYLOAD, "upload_ids": UPLOADS, "existing_paths": {**PATHS, "minItems": 0}}, ["exp_id", "name"]),
    "conditions.batch": obj({**EXPERIMENT, **REVISION, "items": {"type": "array", "minItems": 1, "maxItems": 60, "items": obj({
        "name": {**SHORT, "minLength": 1, "maxLength": 160, "pattern": r"\S"},
        "sample": {"type": "string", "maxLength": 128},
        "status": {"enum": list(CONDITION_STATUSES)},
        "params": COND_KV_MAP,
        "metrics": COND_KV_MAP,
        "note": {"type": "string", "maxLength": 10000},
    }, ["name"])}}, ["exp_id", "items"]),
    "conditions.attach": obj({**EXPERIMENT, **REVISION, "cond_id": COND_ID, "upload_ids": UPLOADS, "existing_paths": {**PATHS, "minItems": 0}}, ["exp_id", "cond_id"]),
    "conditions.detach": obj({**EXPERIMENT, **REVISION, "cond_id": COND_ID, "path": {"type": "string", "minLength": 1, "maxLength": 4096}}, ["exp_id", "cond_id", "path"]),
    "conditions.status": obj({**EXPERIMENT, **REVISION, "cond_id": COND_ID, "status": {"enum": list(CONDITION_STATUSES)}}, ["exp_id", "cond_id", "status"]),
    "conditions.image": obj({**EXPERIMENT, **REVISION, "cond_id": COND_ID, "path": {"type": "string", "minLength": 1, "maxLength": 4096}, "caption": {"type": "string", "maxLength": 512}, "set_cover": {"type": "boolean"}}, ["exp_id", "cond_id", "path"]),
    "conditions.reorder": obj({**EXPERIMENT, **REVISION, "order": {"type": "array", "minItems": 1, "maxItems": 100, "uniqueItems": True, "items": COND_ID}}, ["exp_id", "order"]),
    "conditions.delete": obj({**EXPERIMENT, **REVISION, "cond_id": COND_ID}, ["exp_id", "cond_id"]),
    "conditions.export": obj({**EXPERIMENT, "format": {"enum": ["xlsx", "csv", "md"]}, "cond_ids": {"type": "array", "minItems": 1, "maxItems": 100, "uniqueItems": True, "items": COND_ID}}, ["exp_id", "format"]),
    "measurements.save_run": obj({
        **EXPERIMENT, **REVISION,
        "group_id": COND_ID,
        "run_id": COND_ID,
        "name": {**SHORT, "minLength": 1, "pattern": r"\S"},
        "measured_at": SHORT,
        "operator": SHORT,
        "params": COND_KV_MAP,
        "existing_paths": {**PATHS, "minItems": 0},
        "upload_ids": UPLOADS,
    }, ["exp_id", "group_id", "name", "measured_at"]),
}
VALIDATORS = {name: Draft202012Validator(schema, format_checker=FormatChecker()) for name, schema in SCHEMAS.items()}


def inside(path, parent):
    path, parent = Path(path).resolve(), Path(parent).resolve()
    return path == parent or parent in path.parents


def _resolve_import_relative(original_relative: str, custom_name: str | None) -> str:
    """在保留原有子目录和扩展名的前提下应用安全的导入重命名。"""
    if not custom_name or not custom_name.strip():
        return original_relative
    raw = custom_name.strip()
    if "/" in raw or "\\" in raw or ".." in raw:
        raise WebError("新文件名不能包含路径分隔符或 ..")
    orig_path = PurePosixPath(original_relative.replace("\\", "/"))
    orig_ext = orig_path.suffix
    cleaned = portable_name(raw)
    if orig_ext and not cleaned.lower().endswith(orig_ext.lower()):
        cleaned = portable_name(raw + orig_ext)
    if orig_path.parent != PurePosixPath("."):
        return (orig_path.parent / cleaned).as_posix()
    return cleaned


class WebService:
    def __init__(self, root, *, nas_mode=None):
        self.root = Path(root).expanduser().resolve()
        self.sync_root = self.root
        from . import nas
        self.nas_mode = (nas_mode or ("writer" if nas.writer(self.root) else "viewer")) if nas.is_nas(self.root) else None
        self.nas_id = nas.settings(self.root)["id"] if self.nas_mode else None
        self.guard = threading.RLock()
        self.active = {}
        self.closed = False
        with self.context() as ctx:
            self.state = ctx.meta_dir / "web"
            if self.nas_mode:
                self.state = self.state / self.nas_mode
            if not inside(self.state, self.root) and not (self.nas_mode and inside(self.state, nas.local_dir(self.root, ctx.cfg))):
                raise WebError("网页状态目录越过仓库边界")
            self.state.mkdir(parents=True, exist_ok=True)
            self.jobs_dir = self.state / "jobs"
            self.inbox = self.state / "inbox"
            self.exports = self.state / "exports"
            for directory in (self.jobs_dir, self.inbox, self.exports):
                if directory.is_symlink():
                    raise WebError("网页状态目录不能是符号链接")
                directory.mkdir(exist_ok=True)
        self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="expvault-web")
        self.instance_lock = FileLock(str(self.state / "server.lock"), timeout=0, thread_local=False)
        try:
            self.instance_lock.acquire()
        except Timeout:
            self.executor.shutdown(wait=False)
            raise WebError("这个实验库已有网页管理服务，请使用已打开的管理窗口", status=409, code="BUSY") from None
        try:
            # Initialize WAL/schema before the first parallel dashboard reads in an empty vault.
            with self.context() as ctx:
                ctx.db
                if not self.nas_mode:
                    grouping.hydrate_index(ctx)
        except Exception:
            self.instance_lock.release()
            self.executor.shutdown(wait=False)
            raise

    def context(self):
        from contextlib import contextmanager

        @contextmanager
        def opened():
            from . import nas
            if self.nas_mode:
                try:
                    nas.assert_available(self.root, self.nas_id)
                except (ValueError, OSError) as exc:
                    raise WebError(str(exc), status=409, code="NAS_UNAVAILABLE") from None
            ctx = config.load(self.root)
            if self.nas_mode:
                ctx._nas_read_only = self.nas_mode == "viewer"
            ctx._actor = {"actor": ctx.cfg.get("operator") or "人工", "actor_type": "human", "source": "web"}
            ctx.con = Console(quiet=True, color=False)
            try:
                for path in (self.root / config.CONFIG_NAME, ctx.data_dir, ctx.db_path, ctx.report_dir, ctx.log_path, ctx.meta_dir):
                    if not inside(path, self.root) and not (self.nas_mode and inside(path, nas.local_dir(self.root, ctx.cfg))):
                        raise WebError("配置的数据、索引、报告和状态目录必须位于本实验库内")
                for name, _label, _role in ctx.structure():
                    if not name or Path(name).is_absolute() or PureWindowsPath(name).drive or ".." in name.replace("\\", "/").split("/"):
                        raise WebError("实验子目录配置无效")
                prefix = ctx.cfg.get("naming", {}).get("id_prefix", "E")
                if not isinstance(prefix, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,15}", prefix):
                    raise WebError("实验编号前缀配置无效")
                yield ctx
            finally:
                if ctx._db is not None:
                    ctx.db.close()
        return opened()

    def require_write(self):
        if not self.nas_mode:
            return
        if self.nas_mode == "viewer":
            raise WebError("当前为 NAS 只读连接，请在编辑主机中修改实验", status=403, code="READ_ONLY")
        from . import nas
        with self.context() as ctx:
            nas.require_writer(ctx)

    def refresh_nas(self):
        if not self.nas_mode:
            raise WebError("当前不是 NAS 连接")
        from . import nas
        with self.context() as ctx:
            ctx.db
            result=nas.refresh_index(ctx, force=True)
            return {**result, "storage":nas.status(ctx)}

    def record(self, ctx, exp_id):
        rec = ctx.db.get_experiment(exp_id)
        if not rec:
            raise WebError("实验不存在，请刷新列表", status=404, code="NOT_FOUND")
        folder = ex.exp_dir(ctx, rec)
        if not inside(folder, ctx.data_dir) or folder.resolve() == ctx.data_dir.resolve():
            raise WebError("实验目录越过数据目录边界", status=403)
        for name in (ex.META_NAME, ex.README_NAME, "04_notes", ".expvault", *[row[0] for row in ctx.structure()]):
            if not inside(folder / name, folder):
                raise WebError("实验目录通过链接越界", status=403)
        meta = ex.load_meta(folder)
        if not meta or meta.get("id") != exp_id:
            raise WebError("实验元数据缺失或编号不匹配", status=409, code="CONFLICT")
        return rec

    def file_path(self, ctx, rec, relative, *, registered=True):
        if (not isinstance(relative, str) or not relative or Path(relative).is_absolute() or PureWindowsPath(relative).drive
                or any(p in ("..", ".expvault") for p in relative.replace("\\", "/").split("/"))):
            raise WebError("文件路径无效", status=403)
        folder = ex.exp_dir(ctx, rec).resolve()
        path = folder / relative.replace("\\", "/")
        if path.resolve() == folder or not inside(path, folder) or path.is_symlink():
            raise WebError("文件路径越过实验边界", status=403)
        f = ctx.db.get_file(rec["id"], path.relative_to(folder).as_posix()) if registered else None
        if not path.is_file() or (registered and (not f or f["missing"])):
            raise WebError("文件不存在或尚未登记", status=404, code="NOT_FOUND")
        return path

    def experiment(self, ctx, exp_id):
        rec = self.record(ctx, exp_id)
        folder = ex.exp_dir(ctx, rec)
        meta = ex.load_meta(folder)
        try:
            names=grouping.normalize_names(meta.get("groups"), limit=None)
            invalid_groups=False
        except ValueError:
            names=[]
            invalid_groups=True
        note = folder / "04_notes" / "日志.md"
        if note.is_file() and inside(note, folder):
            with note.open("rb") as stream:
                raw_notes = stream.read(256 * 1024 + 1)
            notes_text = raw_notes[:256 * 1024].decode("utf-8", errors="replace")
        else:
            notes_text, raw_notes = "", b""
        for step in meta.get("steps", []):
            step["references"] = references.decorate(ctx, step.get("references", []))
        blocks = journal.blocks(notes_text, meta.get("journal_entries", []))
        for block in blocks:
            if block["kind"] == "entry":
                block["references"] = references.decorate(ctx, block.get("references", []))
        return {**rec, **meta, "process_conditions": meta.get("process_conditions", []), "groups":names,"groups_invalid":invalid_groups,"revision": sha256_file(folder / ex.META_NAME), "history": meta.get("history", [])[-100:],
                "journal": notes_text, "journal_blocks":blocks, "journal_truncated": len(raw_notes) > 256 * 1024}

    def read(self, name, query):
        with self.context() as ctx:
            if name == "session":
                return {"project": ctx.cfg.get("project") or "我的实验库", "operator": ctx.cfg.get("operator", ""),
                        "root": str(self.root), "roles": [{"role": role, "label": label, "directory": directory} for directory, label, role in ctx.structure()],
                        "max_upload_bytes": 20 * 1024**3, "operations": list(SCHEMAS),
                        "storage": nas.status(ctx)}
            if name == "overview":
                records = ctx.db.list_experiments(include_archived=True)
                return {"experiments": len(records), "running": sum(r["status"] == "running" for r in records),
                        "done": sum(r["status"] == "done" for r in records), "files": sum(r["file_count"] for r in records),
                        "bytes": sum(r["total_bytes"] for r in records), "recent": records[:6], "events": ctx.db.events(limit=15)}
            if name == "experiments":
                limit = self.integer(query.get("limit", "30"), 1, 200)
                offset = self.integer(query.get("offset", "0"), 0, 100000)
                records = ctx.db.list_experiments(include_archived=query.get("archived") == "1")
                keyword = search_text(query.get("q", "").strip())
                if query.get("status"):
                    records = [r for r in records if r["status"] == query["status"]]
                if query.get("group"):
                    group=grouping.normalize_names([query["group"]])[0]
                    records=[r for r in records if group in r.get("groups",[])]
                if query.get("ungrouped") == "1":
                    records=[r for r in records if not r.get("groups")]
                if keyword:
                    file_hits = {f["exp_id"] for f in ctx.db.all_files() if keyword in search_text(f["relpath"] + " " + " ".join(f.get("tags", [])))}
                    records = [r for r in records if keyword in search_text(json.dumps(r, ensure_ascii=False)) or r["id"] in file_hits]
                return {"items": records[offset:offset+limit], "total": len(records), "has_more": len(records) > offset+limit}
            if name == "groups":
                return grouping.catalog(ctx)
            if name == "experiment":
                return self.experiment(ctx, query.get("exp_id", ""))
            if name == "files":
                rec = self.record(ctx, query.get("exp_id", ""))
                files = ctx.db.files_of(rec["id"])
                keyword, role = search_text(query.get("q", "")), query.get("role", "")
                files = [f for f in files if f["role"] != "meta" and (not role or f["role"] == role)
                         and keyword in search_text(f["relpath"] + " " + " ".join(f.get("tags", [])))]
                offset = self.integer(query.get("offset", "0"), 0, 100000)
                limit = self.integer(query.get("limit", "200"), 1, 500)
                return {"items": files[offset:offset+limit], "total": len(files), "has_more": len(files) > offset+limit}
            if name == "uploads":
                exp_id = query.get("exp_id", "")
                self.record(ctx, exp_id)
                return {"items": self.uploads(exp_id)}
            if name == "file-text":
                rec = self.record(ctx, query.get("exp_id", ""))
                path = self.file_path(ctx, rec, query.get("path", ""))
                with path.open("rb") as stream:
                    data = stream.read(200000 + 1)
                if b"\0" in data:
                    raise WebError("该文件为二进制格式，请下载后使用对应软件打开")
                try:
                    value = data[:200000].decode("utf-8-sig")
                except UnicodeDecodeError:
                    raise WebError("该文件不是 UTF-8 文本，请下载后打开") from None
                return {"text": value, "truncated": len(data) > 200000}
            if name == "delete-preview":
                paths = json.loads(query.get("paths", "[]"))
                self.validate("files.remove", {"exp_id": query.get("exp_id", ""), "paths": paths, "confirmation": "DELETE"})
                rec = self.record(ctx, query["exp_id"])
                return self.delete_plan(ctx, rec, paths)
            if name == "delete-experiment-preview":
                rec = self.record(ctx, query.get("exp_id", ""))
                folder = ex.exp_dir(ctx, rec)
                meta = ex.load_meta(folder) or {}
                files = ctx.db.files_of(rec["id"], include_missing=False)
                ext_refs = references.external_incoming(ctx, rec["id"])
                return {
                    "exp_id": rec["id"],
                    "title": meta.get("title") or rec.get("title") or rec["id"],
                    "date": meta.get("date") or rec.get("date") or "",
                    "device": meta.get("device") or rec.get("device") or "",
                    "folder": rec["folder"],
                    "archived": bool(meta.get("archived")),
                    "file_count": len([f for f in files if f.get("role") != "meta"]),
                    "total_bytes": sum(int(f.get("size", 0)) for f in files),
                    "condition_count": len(meta.get("process_conditions") or []),
                    "step_count": len(meta.get("steps") or []),
                    "revision": sha256_file(folder / ex.META_NAME),
                    "external_references": ext_refs,
                }
            if name == "transfer-preview":
                try:
                    exp_ids = json.loads(query.get("exp_ids", "[]"))
                except json.JSONDecodeError:
                    raise WebError("实验列表参数无效") from None
                if not isinstance(exp_ids, list) or not exp_ids or len(exp_ids) > 200:
                    raise WebError("请选择 1–200 个要转移的实验")
                target_ws_id = query.get("target_workspace_id", "").strip()
                all_ws = WorkspaceRegistry(self.sync_root, read_only=True).list()["items"]
                current_ws = next((w for w in all_ws if Path(w["root"]).resolve() == self.root.resolve()), None)
                current_ws_id = current_ws["id"] if current_ws else "default"
                other_ws = [
                    {"id": w["id"], "name": w["name"], "project": w.get("project", ""), "available": w["available"]}
                    for w in all_ws if w["id"] != current_ws_id
                ]
                target_existing_ids = set()
                if target_ws_id:
                    target_ws = next((w for w in all_ws if w["id"] == target_ws_id and w["available"]), None)
                    if target_ws:
                        tctx = config.load(Path(target_ws["root"]))
                        try:
                            target_existing_ids = ex._target_exp_ids(tctx)
                        finally:
                            if tctx._db is not None:
                                tctx.db.close()
                selected_set = set(exp_ids)
                items = []
                incoming_refs = []
                outgoing_refs = []
                for eid in exp_ids:
                    rec = self.record(ctx, eid)
                    folder = ex.exp_dir(ctx, rec)
                    meta = ex.load_meta(folder) or {}
                    files = ctx.db.files_of(eid, include_missing=False)
                    items.append({
                        "exp_id": eid,
                        "title": meta.get("title") or rec.get("title") or eid,
                        "date": meta.get("date") or rec.get("date") or "",
                        "file_count": len([f for f in files if f.get("role") != "meta"]),
                        "total_bytes": sum(int(f.get("size", 0)) for f in files),
                        "condition_count": len(meta.get("process_conditions") or []),
                        "will_rename": eid in target_existing_ids,
                    })
                    for ref in references.external_incoming(ctx, eid):
                        if ref["exp_id"] not in selected_set:
                            incoming_refs.append({**ref, "target_exp_id": eid})
                    for block in [*(meta.get("steps") or []), *(meta.get("journal_entries") or [])]:
                        for ref in block.get("references") or []:
                            ref_exp = ref.get("exp_id", "")
                            if ref_exp and ref_exp != eid and ref_exp not in selected_set:
                                outgoing_refs.append({"from_exp_id": eid, "to_exp_id": ref_exp, "path": ref.get("path", "")})
                return {
                    "current_workspace": {"id": current_ws_id, "name": current_ws["name"] if current_ws else "默认工作空间"},
                    "workspaces": other_ws,
                    "items": items,
                    "incoming_references": incoming_refs[:20],
                    "outgoing_references": outgoing_refs[:20],
                }
            if name == "backups":
                with self.vault_context() as vctx:
                    targets = []
                    for target in vctx.cfg["backup"].get("targets", []):
                        path = vctx.resolve_target_path(target)
                        has_snaps = (path / backup.TARGET_MARK).is_file() and (path / backup.SNAP_DIR).is_dir()
                        snap_count = len(web_backups.snapshots(path)) if has_snaps else 0
                        targets.append({
                            "name": target["name"],
                            "path": str(path),
                            "enabled": bool(target.get("enabled", True)),
                            "available": backup.path_available(path),
                            "has_snapshots": has_snaps and snap_count > 0,
                            "snapshot_count": snap_count,
                        })
                    history = vctx.db.backups(limit=100)
                workspaces = WorkspaceRegistry(self.sync_root, read_only=True).list()["items"]
                cur_ws = next((w for w in workspaces if Path(w["root"]).resolve() == self.root.resolve()), None)
                return {
                    "targets": targets,
                    "history": history,
                    "vault_root": str(self.sync_root),
                    "is_subworkspace": self.root != self.sync_root,
                    "current_workspace_id": cur_ws["id"] if cur_ws else "default",
                    "workspaces": [{"id": w["id"], "name": w["name"], "available": w["available"]} for w in workspaces],
                }
        raise WebError("接口不存在", status=404)

    def vault_context(self):
        @contextmanager
        def opened():
            if self.nas_mode:
                try:
                    nas.assert_available(self.sync_root, self.nas_id)
                except (ValueError, OSError) as exc:
                    raise WebError(str(exc), status=409, code="NAS_UNAVAILABLE") from None
            ctx = config.load(self.sync_root)
            if self.nas_mode:
                ctx._nas_read_only = self.nas_mode == "viewer"
            ctx._actor = {"actor": ctx.cfg.get("operator") or "人工", "actor_type": "human", "source": "web"}
            ctx.con = Console(quiet=True, color=False)
            try:
                yield ctx
            finally:
                if ctx._db is not None:
                    ctx.db.close()
        return opened()

    @contextmanager
    def lock_all_workspaces(self):
        """Acquire harness.lock across all available workspaces in deterministic order."""
        reg = WorkspaceRegistry(self.sync_root, read_only=True)
        items = reg.list()["items"]
        lock_paths = []
        for item in items:
            if not item.get("available"):
                continue
            ws_ctx = config.load(Path(item["root"]))
            try:
                ws_ctx.meta_dir.mkdir(parents=True, exist_ok=True)
                lock_paths.append(str((ws_ctx.meta_dir / "harness.lock").resolve()))
            finally:
                if ws_ctx._db is not None:
                    ws_ctx.db.close()
        with ExitStack() as stack:
            for lp in sorted(set(lock_paths)):
                stack.enter_context(FileLock(lp, timeout=0))
            yield items

    def backup_source(self, values):
        target, directory = values.get("target", ""), values.get("directory", "")
        if bool(target) == bool(directory):
            raise WebError("请选择一个备份目标，或填写已有备份目录")
        if directory:
            path = Path(directory).expanduser()
            if not path.is_absolute():
                raise WebError("请输入备份目录的绝对路径")
        else:
            with self.vault_context() as vctx:
                item = vctx.target_by_name(target)
                if item:
                    path = vctx.resolve_target_path(item)
                else:
                    with self.context() as ctx:
                        item = ctx.target_by_name(target)
                        if not item:
                            raise WebError("备份目标不存在")
                        path = ctx.resolve_target_path(item)
        return web_backups.target_directory(path)

    def backup_snapshots(self, values):
        target = self.backup_source(values)
        latest_path = target / backup.LATEST
        latest = read_json(latest_path, {}) if latest_path.is_file() and not latest_path.is_symlink() else {}
        return {"directory": str(target), "items": web_backups.snapshots(target),
                "latest": latest.get("snapshot") if isinstance(latest, dict) else None}

    def backup_files(self, values):
        target = self.backup_source(values)
        identity = values.get("snapshot", "")
        manifest, entries = web_backups.snapshot_files(target, identity, values.get("contains", ""),
                                                       workspace_id=values.get("workspace_id", ""))
        offset = self.integer(values.get("offset", 0), 0, 10000000)
        limit = self.integer(values.get("limit", 100), 1, 200)
        scope = web_backups._manifest_scope(manifest, manifest.get("files", []))
        return {"items": entries[offset:offset+limit], "total": len(entries),
                "bytes": sum(item["size"] for item in entries), "has_more": offset + limit < len(entries),
                "scope": scope,
                "workspaces": manifest.get("workspaces") or [],
                "suggested_destination": str(self.sync_root.parent / ("恢复-" + identity))}

    def backup_download(self, values):
        target = self.backup_source(values)
        _manifest, entries = web_backups.snapshot_files(target, values.get("snapshot", ""))
        entry = next((item for item in entries if item["path"] == values.get("path")), None)
        source = web_backups.object_file(target, entry) if entry else None
        if source is None:
            raise WebError("快照中的文件不存在或不完整", status=404)
        return source, Path(entry["path"]).name

    def backup_restore_preview(self, values):
        self.validate("backup.restore", values)
        return web_backups.restore_preview(self.backup_source(values), values["snapshot"], values.get("contains", ""),
                                           values["destination"], self.sync_root,
                                           workspace_id=values.get("workspace_id", ""))

    def backup_restore_inplace_preview(self, values):
        self.validate("backup.restore_inplace", values)
        target = self.backup_source(values)
        manifest, _entries = web_backups.snapshot_files(target, values["snapshot"], values.get("contains", ""),
                                                        workspace_id=values.get("workspace_id", ""))
        scope = web_backups._manifest_scope(manifest, manifest.get("files", []))
        dest_root = self.sync_root if scope == "vault" else self.root
        return web_backups.restore_inplace_preview(
            target, values["snapshot"], values.get("contains", ""),
            dest_root, values["mode"], workspace_id=values.get("workspace_id", ""),
        )

    def _resolve_nas_sync_root(self, values):
        conn_id = (values.get("connection_id") or "").strip()
        nas_root = (values.get("nas_root") or "").strip()
        if conn_id:
            from .nas_libraries import Connections
            nas_root = Connections().get(conn_id)["root"]
        if not nas_root:
            raise WebError("请选择已保存的 NAS 连接，或填写 NAS 挂载目录路径")
        return nas_root

    def nas_sync_status(self):
        if self.nas_mode:
            return {"nas": True, "last": None, "workspaces": []}
        workspaces = WorkspaceRegistry(self.sync_root, read_only=True).list()["items"]
        return {
            "nas": False,
            "last": nas_sync.last_sync_info(self.sync_root),
            "vault_root": str(self.sync_root),
            "workspaces": [{"id": w["id"], "name": w["name"], "available": w["available"]} for w in workspaces],
        }

    def nas_sync_preview(self, values):
        if self.nas_mode:
            raise WebError("当前打开的是 NAS 实验库，请在本机实验库中执行同步到 NAS")
        self.validate("nas.sync", values)
        nas_root = self._resolve_nas_sync_root(values)
        return nas_sync.preview_sync(
            self.sync_root,
            nas_root,
            direction=values["direction"],
            workspace_ids=values.get("workspace_ids"),
            exp_ids=values.get("exp_ids"),
            overwrite_policy=values.get("overwrite_policy", "newer"),
            initialize=bool(values.get("initialize", False)),
        )

    def restored_backup(self, request_id):
        job = self.job(request_id)
        result = job.get("result") or {}
        if job["operation"] != "backup.restore" or job["status"] != "succeeded" or not result.get("can_open"):
            raise WebError("请选择已完成的完整恢复任务")
        folder = Path(result["destination"])
        marker = folder / ".expvault/restore.json"
        if (folder.resolve() != folder or not folder.is_dir() or marker.is_symlink() or marker.parent.is_symlink()
                or not marker.resolve().is_relative_to(folder)):
            raise WebError("恢复目录不可用，请检查目录是否移动")
        if not marker.is_file() or read_json(marker, None) != {"job_id": request_id}:
            raise WebError("恢复目录已变化，请核对恢复结果")
        return folder, result["source_root"]

    @staticmethod
    def integer(value, minimum, maximum):
        try:
            result = int(value)
            if not minimum <= result <= maximum:
                raise ValueError
            return result
        except (ValueError, TypeError):
            raise WebError("分页参数无效") from None

    def validate(self, operation, arguments):
        if not isinstance(operation, str) or operation not in VALIDATORS:
            raise WebError("不支持的网页操作")
        error = next(VALIDATORS[operation].iter_errors(arguments), None)
        if error:
            raise WebError("参数无效，请检查填写的字段、日期和标签", data={"field": ".".join(str(p) for p in error.absolute_path), "constraint": error.validator})
        values = arguments.get("variants", []) if operation == "experiments.batch" else [arguments.get("changes", arguments)]
        try:
            for value in values:
                if "groups" in value:
                    grouping.normalize_names(value["groups"])
            if operation in ("groups.rename", "groups.dissolve"):
                grouping.normalize_names([arguments["name"]])
                if operation == "groups.rename":
                    grouping.normalize_names([arguments["new_name"]])
        except ValueError as exc:
            raise WebError(str(exc)) from None
        if operation == "files.import":
            if set(arguments.get("file_tags", {})) - set(arguments["upload_ids"]):
                raise WebError("文件标签只能用于本次导入清单中的文件")
            if set(arguments.get("file_names", {})) - set(arguments["upload_ids"]):
                raise WebError("文件重命名只能用于本次导入清单中的文件")

    def upload_manifest(self, upload_id, exp_id):
        if not re.fullmatch(r"[a-f0-9]{32}", upload_id):
            raise WebError("上传编号无效")
        directory = self.inbox / upload_id
        info = directory / ".upload.json"
        if directory.is_symlink() or info.is_symlink() or not inside(directory, self.inbox):
            raise WebError("上传暂存路径无效", status=403)
        value = read_json(info, None)
        if not value or value.get("exp_id") != exp_id:
            raise WebError("暂存文件不存在或属于其他实验", status=404)
        name = value.get("name", "")
        path = directory / name
        if not name or Path(name).name != name or path.is_symlink() or not path.is_file() or not inside(path, directory):
            raise WebError("暂存文件丢失或路径无效", status=404)
        return value, path

    def uploads(self, exp_id):
        result = []
        for directory in sorted(self.inbox.iterdir()):
            if not directory.is_dir() or not re.fullmatch(r"[a-f0-9]{32}", directory.name):
                continue
            try:
                value, path = self.upload_manifest(directory.name, exp_id)
                result.append({"id": directory.name, "name": value["name"], "relative": value["relative"], "size": path.stat().st_size,
                               "tags": value.get("tags", []), "kind": file_kind(path)})
            except WebError:
                continue
        return result

    def import_phone_file(self, exp_id, item, cancel):
        if self.nas_mode != "writer":
            raise WebError("请在 NAS 编辑主机上开启扫码传入", status=403)
        self.require_write()
        result = import_items(self.root, exp_id, [item], cancel=cancel)
        if not (result["imported"] or result["duplicates"]):
            raise WebError("文件未能导入 NAS")
        with self.context() as ctx:
            nas.publish_checksums(ctx)

    def submit(self, request_id, operation, arguments):
        if operation not in ("reports.export", "conditions.export", "files.export", "experiments.verify", "backup.restore"):
            self.require_write()
        transaction = getattr(self, "sync_root", self.root)/".expvault/sync/transaction.json"
        pending = read_json(transaction, None)
        if operation != "backup.restore" and transaction.exists() and (not isinstance(pending,dict) or not pending.get("committed")):
            raise WebError("同步正在提交或恢复记录，请稍后再保存", status=409, code="BUSY")
        if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,128}", request_id):
            raise WebError("操作编号无效")
        self.validate(operation, arguments)
        digest = hashlib.sha256(json.dumps([operation, arguments], sort_keys=True, ensure_ascii=False, allow_nan=False).encode()).hexdigest()
        path = self.jobs_dir / f"{request_id}.json"
        with self.guard, FileLock(str(self.state / "requests.lock"), timeout=2):
            if self.closed:
                raise WebError("网页服务正在关闭", status=503)
            old = read_json(path, None)
            if old:
                if old.get("digest") != digest:
                    raise WebError("操作编号已用于其他内容，请刷新后重试", status=409, code="CONFLICT")
                return self.job(request_id)
            job = {"id": request_id, "operation": operation, "digest": digest, "status": "queued", "progress": 0,
                   "message": "等待执行", "created_at": now_iso(),
                   "can_cancel": operation in ("files.import", "files.export", "backup.restore", "backup.restore_inplace", "nas.sync"),
                   "exp_id": arguments.get("exp_id", "")}
            write_json(path, job)
            cancel = threading.Event()
            self.active[request_id] = cancel
            self.executor.submit(self.run, job, arguments, cancel)
            return self.public_job(job)

    def public_job(self, job):
        return {key: value for key, value in job.items() if key != "digest"}

    def job(self, request_id):
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,128}", request_id):
            raise WebError("任务编号无效")
        with self.guard:
            job = read_json(self.jobs_dir / f"{request_id}.json", None)
            if not job:
                raise WebError("任务不存在", status=404)
            if job["status"] in ("queued", "running") and request_id not in self.active:
                job.update(status="interrupted", message="服务曾中断，结果未确认；请先检查实际数据，不会自动重复执行")
        return self.public_job(job)

    def cancel(self, request_id):
        job = self.job(request_id)
        if not job.get("can_cancel"):
            raise WebError("这项操作已开始后需要等待完成")
        with self.guard:
            if request_id in self.active:
                self.active[request_id].set()
        return job

    def running_jobs(self):
        with self.guard:
            return [self.job(key) for key in self.active]

    def run(self, job, arguments, cancel):
        path = self.jobs_dir / f"{job['id']}.json"
        def progress(done, total, message):
            with self.guard:
                job.update(progress=min(99, int(done*100/max(total, 1))), message=message)
                write_json(path, job)
        try:
            if job["operation"] not in ("reports.export", "conditions.export", "files.export", "experiments.verify", "backup.restore"):
                self.require_write()
            job.update(status="running", message="正在执行", started_at=now_iso())
            write_json(path, job)
            op = job["operation"]
            if op == "backup.restore":
                try:
                    result = web_backups.restore(self.backup_source(arguments), arguments["snapshot"],
                                                 arguments.get("contains", ""), arguments["destination"],
                                                 self.sync_root, job_id=job["id"], progress=progress, cancel=cancel,
                                                 workspace_id=arguments.get("workspace_id", ""))
                except InterruptedError:
                    job.update(status="cancelled", message="已取消恢复", result={"cancelled": True})
                else:
                    job.update(status="succeeded", message=f'已恢复 {result["files"]} 个文件',
                               result={**result, "job_id": job["id"]})
            elif op == "backup.restore_inplace":
                mode = arguments["mode"]
                if mode == "overwrite" and arguments.get("confirmation") != "RESTORE":
                    raise WebError("覆盖恢复需要输入大写 RESTORE 确认")
                target_dir = self.backup_source(arguments)
                manifest, _entries = web_backups.snapshot_files(
                    target_dir, arguments["snapshot"], arguments.get("contains", ""),
                    workspace_id=arguments.get("workspace_id", ""),
                )
                scope = web_backups._manifest_scope(manifest, manifest.get("files", []))
                dest_root = self.sync_root if scope == "vault" else self.root
                with self.vault_context() as vctx:
                    actor = dict(vctx._actor)
                try:
                    with self.lock_all_workspaces():
                        result = web_backups.restore_inplace(
                            target_dir, arguments["snapshot"], arguments.get("contains", ""),
                            dest_root, mode, workspace_id=arguments.get("workspace_id", ""),
                            progress=progress, cancel=cancel, actor=actor,
                        )
                except InterruptedError:
                    job.update(status="cancelled", message="已取消恢复", result={"cancelled": True})
                else:
                    job.update(
                        status="succeeded",
                        message=f'恢复完成：新增 {result["created"]}，覆盖 {result["overwritten"]}，跳过 {result["skipped"]}',
                        result={**result, "job_id": job["id"]},
                    )
            elif op == "backup.create":
                scope = arguments.get("scope", "vault")
                workspace_ids = arguments.get("workspace_ids")
                with self.vault_context() as vctx:
                    target = vctx.target_by_name(arguments["target"])
                    if not target or not target.get("enabled", True):
                        raise WebError("备份目标不存在或未启用")
                    destination = vctx.resolve_target_path(target)
                    if not backup.path_available(destination):
                        raise WebError("备份目标未连接")
                    destination.mkdir(parents=True, exist_ok=True)
                    if scope == "vault":
                        with self.lock_all_workspaces() as ws_items:
                            available_ids = {ws["id"] for ws in ws_items if ws.get("available")}
                            if workspace_ids:
                                missing_ws = [wid for wid in workspace_ids if wid not in available_ids]
                                if missing_ws:
                                    raise WebError("所选工作空间不存在或当前不可用")
                            for ws in ws_items:
                                if ws.get("available"):
                                    wctx = config.load(Path(ws["root"]))
                                    try:
                                        if inside(destination, wctx.data_dir):
                                            raise WebError("备份目标不能位于实验数据目录中")
                                    finally:
                                        if wctx._db is not None:
                                            wctx.db.close()
                            with FileLock(str(destination / ".expvault-harness.lock"), timeout=0):
                                result = backup.backup_vault(
                                    vctx, destination, workspaces=ws_items,
                                    workspace_ids=workspace_ids,
                                    name=target["name"], prune=False, progress=progress,
                                )
                    else:
                        with self.context() as ctx, FileLock(str(ctx.meta_dir / "harness.lock"), timeout=0):
                            if inside(destination, ctx.data_dir):
                                raise WebError("备份目标不能位于实验数据目录中")
                            with FileLock(str(destination / ".expvault-harness.lock"), timeout=0):
                                result = backup.backup(ctx, destination, name=target["name"], prune=False, progress=progress)
                if result["stats"]["errors"]:
                    raise WebError("部分文件备份失败，请检查结果", data=result)
                ws_cnt = len(result.get("workspaces") or [])
                if scope == "vault" and result.get("selection") == "custom":
                    scope_text = f"自选 {ws_cnt} 个工作空间"
                elif scope == "vault":
                    scope_text = f"全库（{ws_cnt} 个工作空间）"
                else:
                    scope_text = "当前工作空间"
                job.update(status="succeeded", result=result, message=f'{scope_text}备份完成 · {result["stats"]["files"]} 个文件')
            elif op == "experiments.transfer":
                target_ws_id = arguments["target_workspace_id"]
                reg = WorkspaceRegistry(self.sync_root, read_only=True)
                all_ws = reg.list()["items"]
                src_ws = next((w for w in all_ws if Path(w["root"]).resolve() == self.root.resolve()), None)
                tgt_ws = next((w for w in all_ws if w["id"] == target_ws_id), None)
                if not tgt_ws or not tgt_ws.get("available"):
                    raise WebError("目标工作空间不存在或不可用")
                tgt_root = Path(tgt_ws["root"]).resolve()
                if tgt_root == self.root.resolve():
                    raise WebError("目标工作空间不能与当前工作空间相同")
                src_ws_name = src_ws["name"] if src_ws else "默认工作空间"
                tgt_ws_name = tgt_ws["name"]
                with self.context() as src_ctx:
                    tgt_ctx = config.load(tgt_root)
                    if self.nas_mode:
                        tgt_ctx._nas_read_only = self.nas_mode == "viewer"
                    tgt_ctx._actor = dict(src_ctx._actor)
                    tgt_ctx.con = Console(quiet=True, color=False)
                    try:
                        locks = sorted({
                            str((src_ctx.meta_dir / "harness.lock").resolve()),
                            str((tgt_ctx.meta_dir / "harness.lock").resolve()),
                        })
                        with ExitStack() as stack:
                            for lp in locks:
                                Path(lp).parent.mkdir(parents=True, exist_ok=True)
                                stack.enter_context(FileLock(lp, timeout=0))
                            exp_ids = arguments["exp_ids"]
                            records = [self.record(src_ctx, eid) for eid in exp_ids]
                            reserved_ids = {r["id"] for r in records}
                            transferred = []
                            for idx, rec in enumerate(records, start=1):
                                progress(idx - 1, max(len(records), 1), f'正在转移 {idx}/{len(records)} · {rec["id"]}')
                                for item in self.uploads(rec["id"]):
                                    try:
                                        self.discard_upload(item["id"], rec["id"])
                                    except WebError:
                                        pass
                                transferred.append(
                                    ex.transfer_experiment(
                                        src_ctx, tgt_ctx, rec,
                                        src_ws_name=src_ws_name, tgt_ws_name=tgt_ws_name,
                                        reserved_ids=reserved_ids,
                                    )
                                )
                            if self.nas_mode == "writer":
                                nas.publish_checksums(src_ctx)
                                nas.publish_checksums(tgt_ctx)
                    finally:
                        if tgt_ctx._db is not None:
                            tgt_ctx.db.close()
                result = {
                    "transferred": transferred,
                    "count": len(transferred),
                    "target_workspace": {"id": tgt_ws["id"], "name": tgt_ws_name},
                    "source_workspace": {"id": src_ws["id"] if src_ws else "default", "name": src_ws_name},
                }
                job.update(
                    status="succeeded",
                    result=result,
                    message=f'已将 {len(transferred)} 个实验转移到「{tgt_ws_name}」',
                )
            elif op == "nas.sync":
                if self.nas_mode:
                    raise WebError("当前打开的是 NAS 实验库，请在本机实验库中执行同步到 NAS")
                nas_root = self._resolve_nas_sync_root(arguments)
                with self.vault_context() as vctx:
                    actor = dict(vctx._actor)
                try:
                    result = nas_sync.run_sync(
                        self.sync_root,
                        nas_root,
                        direction=arguments["direction"],
                        workspace_ids=arguments.get("workspace_ids"),
                        exp_ids=arguments.get("exp_ids"),
                        overwrite_policy=arguments.get("overwrite_policy", "newer"),
                        initialize=bool(arguments.get("initialize", False)),
                        name=arguments.get("name", ""),
                        progress=progress,
                        cancel=cancel,
                        actor=actor,
                    )
                except InterruptedError:
                    job.update(status="cancelled", message="已取消 NAS 同步", result={"cancelled": True})
                else:
                    job.update(
                        status="succeeded",
                        message=f'NAS 同步完成：推送 {result["experiments_pushed"]} 个实验/{result["files_copied_nas"]} 文件，拉取 {result["experiments_pulled"]} 个实验/{result["files_copied_local"]} 文件',
                        result=result,
                    )
            elif op == "files.import":
                items = []
                file_names = arguments.get("file_names", {})
                for upload_id in arguments["upload_ids"]:
                    value, source = self.upload_manifest(upload_id, arguments["exp_id"])
                    relative = _resolve_import_relative(value["relative"], file_names.get(upload_id))
                    items.append(ImportItem(source, relative, source.stat().st_size, file_kind(source),
                                            tags=normalize_tags(arguments.get("file_tags", {}).get(upload_id, value.get("tags", [])) + arguments.get("tags", [])), key=upload_id, origin="网页上传"))
                result = import_items(self.root, arguments["exp_id"], items, role=arguments.get("role", "auto"),
                                      deduplicate=arguments.get("deduplicate", True), cancel=cancel, progress=progress)
                for item in items:
                    if item.key in result["imported"] + result["duplicates"]:
                        self.discard_upload(item.key, arguments["exp_id"])
                job.update(status="cancelled" if result["cancelled"] else ("partial" if result["errors"] else "succeeded"),
                           result=result, message=f"导入 {len(result['imported'])} 个，重复 {len(result['duplicates'])} 个，失败 {len(result['errors'])} 个")
            elif op == "files.tags":
                set_file_tags(self.root, arguments["exp_id"], arguments["paths"], arguments["tags"], merge=arguments.get("merge", False),
                              expected_revision=arguments.get("expected_revision"), source="web")
                job.update(status="succeeded", result={"updated": len(arguments["paths"])}, message="文件标签已保存")
            elif op == "files.export":
                result = self._package_files_zip(arguments["exp_id"], arguments["paths"], progress=progress, cancel=cancel)
                if result.get("cancelled"):
                    job.update(status="cancelled", message="已取消打包下载", result={"cancelled": True})
                else:
                    job.update(status="succeeded", result=result, message=f'已打包 {result["count"]} 个文件（{result["name"]}）')
            else:
                with self.context() as ctx, FileLock(str(ctx.meta_dir / "harness.lock"), timeout=0):
                    result = self.execute(ctx, op, arguments, progress=progress) if op in ("experiments.batch","experiments.groups","experiments.bulk_archive","groups.rename","groups.dissolve") else self.execute(ctx, op, arguments)
                if op == "experiments.bulk_archive":
                    verb = "归档" if result.get("archived") else "取消归档"
                    message = f'已批量{verb} {result["updated"]} 个实验'
                elif op in ("experiments.groups", "groups.rename", "groups.dissolve"):
                    message = f'已更新 {result["updated"]} 个实验的分组'
                else:
                    message = "操作已完成"
                job.update(status="succeeded", result=result, message=message)
            if op not in ("backup.restore", "backup.restore_inplace", "nas.sync", "experiments.transfer", "files.export") and self.nas_mode == "writer" and job.get("status") in ("succeeded", "partial", "cancelled"):
                from . import nas
                with self.context() as ctx:
                    nas.publish_checksums(ctx)
        except WebError as exc:
            job.update(status="failed", message=str(exc), error={"code": exc.code, "data": exc.data})
        except Timeout:
            job.update(status="failed", message="另一个写操作正在执行，请等待完成后再试", error={"code": "BUSY"})
        except ValueError as exc:
            job.update(status="failed", message=str(exc), error={"code": "INVALID_ARGUMENTS"})
        except Exception:
            job.update(status="failed", message="存储操作未完成，请检查磁盘、权限和实际数据后再重试", error={"code": "IO_ERROR"})
        finally:
            with self.guard:
                job.update(finished_at=now_iso(), progress=100)
                try:
                    write_json(path, job)
                finally:
                    self.active.pop(job["id"], None)

    def revision(self, ctx, rec, args):
        expected = args.get("expected_revision")
        if expected and sha256_file(ex.exp_dir(ctx, rec) / ex.META_NAME) != expected:
            raise WebError("实验已在其他窗口更新，请刷新后核对再保存", status=409, code="CONFLICT")

    def refresh(self, ctx, rec):
        folder = ex.exp_dir(ctx, rec)
        meta = ex.load_meta(folder)
        ctx.db.upsert_experiment({**meta, "folder": rec["folder"]})
        if self.nas_mode:
            nas.refresh_index(ctx, force=True)
        else:
            ex.scan_files(ctx, folder, meta)
        ex.write_readme(ctx, meta, ctx.db.files_of(rec["id"], include_missing=False), folder=folder)
        for relative in (ex.META_NAME, "04_notes/日志.md"):
            path = folder / relative
            if path.is_file():
                stat = path.stat()
                ctx.db.upsert_file(rec["id"], {"relpath": relative, "size": stat.st_size, "mtime": stat.st_mtime,
                                              "sha256": sha256_file(path), "role": ctx.role_for(relative)})
        ctx.db.commit()

    def delete_plan(self, ctx, rec, paths):
        meta = ex.load_meta(ex.exp_dir(ctx, rec))
        referenced = references.incoming(ctx, rec["id"])
        size = 0
        for relative in paths:
            path = self.file_path(ctx, rec, relative)
            f = ctx.db.get_file(rec["id"], path.relative_to(ex.exp_dir(ctx, rec)).as_posix())
            if f["role"] == "meta" or f["relpath"] in referenced or f["relpath"] == "04_notes/日志.md":
                raise WebError("所选文件是元数据、日志或仍被步骤 / 日志 / 工艺条件引用；请先在对应记录中解除关联", status=409, code="PROTECTED_FILE")
            size += path.stat().st_size
        return {"paths": paths, "files": len(paths), "bytes": size}

    def discard_upload(self, upload_id, exp_id):
        _value, path = self.upload_manifest(upload_id, exp_id)
        shutil.rmtree(path.parent)

    def execute(self, ctx, operation, args, *, progress=None):
        if operation == "experiments.bulk_archive":
            flag = bool(args["archived"])
            records = [self.record(ctx, key) for key in args["exp_ids"]]
            updated_ids = []
            for idx, rec in enumerate(records, start=1):
                if progress:
                    progress(idx - 1, max(len(records), 1), f'正在{"归档" if flag else "取消归档"} {idx}/{len(records)} · {rec["id"]}')
                meta = ex.load_meta(ex.exp_dir(ctx, rec)) or {}
                if bool(meta.get("archived")) != flag:
                    ex.archive(ctx, rec, flag)
                    self.refresh(ctx, rec)
                    updated_ids.append(rec["id"])
            return {"updated": len(updated_ids), "skipped": len(records) - len(updated_ids), "archived": flag, "exp_ids": updated_ids}
        if operation in ("experiments.groups","groups.rename","groups.dissolve"):
            if operation == "experiments.groups":
                names=grouping.normalize_names(args["groups"])
                records=[self.record(ctx,key) for key in args["exp_ids"]]
            else:
                name=grouping.normalize_names([args["name"]])[0]
                new_name=grouping.normalize_names([args["new_name"]])[0] if operation == "groups.rename" else None
                records=[self.record(ctx,rec["id"]) for rec in ctx.db.list_experiments(include_archived=True)]
            changes=[]
            for rec in records:
                meta=ex.load_meta(ex.exp_dir(ctx,rec))
                old=grouping.normalize_names(meta.get("groups"), limit=None)
                if operation == "experiments.groups":
                    new=grouping.normalize_names(list(set(old)|set(names)), limit=max(20,len(old))) if args["mode"] == "add" else [value for value in old if value not in names]
                else:
                    if name not in old:
                        continue
                    new=grouping.normalize_names([new_name if value==name else value for value in old], limit=max(20,len(old))) if new_name else [value for value in old if value!=name]
                changes.append((rec,meta,new))
            result=grouping.apply(ctx,changes,progress=progress)
            if operation == "groups.rename":result["name"]=new_name
            return result
        if operation == "experiments.create":
            values = dict(args)
            if "date" in values:
                values["date_str"] = values.pop("date")
            rec = ex.create(ctx, **values)
            self.refresh(ctx, rec)
            return self.experiment(ctx, rec["id"])
        if operation == "reports.export":
            export_id = uuid.uuid4().hex
            path = ctx.report_dir / f"web-{datetime.now():%Y%m%d-%H%M%S}-{export_id[:8]}.{args['format']}"
            output = report.export_html(ctx, path) if args["format"] == "html" else report.export_xlsx(ctx, path)
            write_json(self.exports / f"{export_id}.json", {"path": output.relative_to(ctx.report_dir).as_posix(), "name": output.name})
            return {"id": export_id, "name": output.name, "url": f"/api/report?id={export_id}"}
        if operation == "backup.create":
            target = ctx.target_by_name(args["target"])
            if not target or not target.get("enabled", True):
                raise WebError("备份目标不存在或未启用")
            destination = ctx.resolve_target_path(target)
            if inside(destination, ctx.data_dir):
                raise WebError("备份目标不能位于实验数据目录中")
            if not backup.path_available(destination):
                raise WebError("备份目标未连接")
            destination.mkdir(parents=True, exist_ok=True)
            with FileLock(str(destination / ".expvault-harness.lock"), timeout=0):
                result = backup.backup(ctx, destination, name=target["name"], prune=False)
            if result["stats"]["errors"]:
                raise WebError("部分文件备份失败，请检查结果", data=result)
            return result
        rec = self.record(ctx, args["exp_id"])
        self.revision(ctx, rec, args)
        if operation in ("experiments.duplicate","experiments.batch"):
            source = ex.load_meta(ex.exp_dir(ctx,rec))
            plans = templates.prepare(source,args["variants"] if operation == "experiments.batch" else [args.get("changes",{})],
                                      copy_instruments=args.get("copy_instruments",True),copy_notes=args.get("copy_notes",False),
                                      replace_params=operation == "experiments.duplicate")
            for plan in plans:
                self.validate("experiments.create",plan)
            created, batch_id = templates.create_many(ctx,source,plans,progress=progress,source_revision=sha256_file(ex.exp_dir(ctx,rec)/ex.META_NAME))
            if operation == "experiments.duplicate":
                return self.experiment(ctx,created[0]["id"])
            return {"items":[{key:item[key] for key in ("id","title","date","device","status")} for item in created],"count":len(created),"batch_id":batch_id,"source_id":rec["id"]}
        if operation == "experiments.update":
            if "status" in args["changes"] and ex.load_meta(ex.exp_dir(ctx, rec)).get("archived"):
                raise WebError("实验已归档，请先恢复实验再修改状态", status=409, code="CONFLICT")
            ex.update(ctx, rec, args["changes"])
        elif operation == "experiments.archive":
            ex.archive(ctx, rec, args["archived"])
        elif operation == "experiments.delete":
            for item in self.uploads(rec["id"]):
                try:
                    self.discard_upload(item["id"], rec["id"])
                except WebError:
                    pass
            return ex.delete_experiment(ctx, rec)
        elif operation == "notes.add":
            ex.append_note(ctx, rec, args["text"], args.get("author", ""), references=args.get("references"))
        elif operation == "notes.references":
            journal.update_references(ctx, rec, args["note_id"], args["references"])
        elif operation in ("steps.add", "steps.update"):
            staged = [self.upload_manifest(upload_id, rec["id"])[1] for upload_id in args.get("upload_ids", [])]
            existing = [self.file_path(ctx, rec, value) for value in args.get("image_paths", [])]
            result = steps.record(ctx, rec, title=args.get("title"), text=args.get("text"),
                                  images=[str(path) for path in staged + existing], edit=args.get("number"), clear_images=args.get("clear_images", False), references=args.get("references"))
            sources = staged + existing
            if sources:
                folder = ex.exp_dir(ctx, rec)
                meta = ex.load_meta(folder)
                labels = [self.upload_manifest(upload_id, rec["id"])[0].get("tags", []) for upload_id in args.get("upload_ids", [])]
                labels.extend(ctx.db.get_file(rec["id"], path.relative_to(folder.resolve()).as_posix()).get("tags", []) for path in existing)
                for image, tags in zip(result["images"][-len(sources):], labels):
                    meta.setdefault("file_tags", {})[image["path"]] = normalize_tags(tags)
                ex.save_meta(folder, meta)
            for upload_id in args.get("upload_ids", []):
                self.discard_upload(upload_id, rec["id"])
            self.refresh(ctx, rec)
            return result
        elif operation == "files.remove":
            self.delete_plan(ctx, rec, args["paths"])
            result = ex.remove_files(ctx, rec, args["paths"], literal=True)
            self.refresh(ctx, rec)
            if result["failed"]:
                raise WebError("部分文件未删除，请刷新核对", data=result)
            return result
        elif operation == "experiments.verify":
            result = ex.verify(ctx, exp_id=rec["id"], rehash=True)
            return {**result, "healthy": not any(result.get(key) for key in ("modified", "missing", "unregistered", "bad_meta", "unverified"))}
        elif operation == "uploads.discard":
            for upload_id in args["upload_ids"]:
                self.discard_upload(upload_id, rec["id"])
            return {"discarded": len(args["upload_ids"])}
        elif operation == "conditions.save":
            upload_sources = []
            for upload_id in args.get("upload_ids", []):
                info, path = self.upload_manifest(upload_id, rec["id"])
                upload_sources.append((path, info.get("name", path.name), info.get("tags", [])))
            existing = [
                self.file_path(ctx, rec, rel).relative_to(ex.exp_dir(ctx, rec).resolve()).as_posix()
                for rel in args.get("existing_paths", [])
            ]
            payload = {k: args[k] for k in ("id", "name", "sample", "status", "params", "metrics", "note", "images", "files") if k in args}
            proc_conditions.save_condition(ctx, rec, payload, upload_sources=upload_sources, existing_paths=existing)
            for upload_id in args.get("upload_ids", []):
                self.discard_upload(upload_id, rec["id"])
        elif operation == "conditions.batch":
            proc_conditions.batch_create(ctx, rec, args["items"])
        elif operation == "conditions.attach":
            upload_sources = []
            for upload_id in args.get("upload_ids", []):
                info, path = self.upload_manifest(upload_id, rec["id"])
                upload_sources.append((path, info.get("name", path.name), info.get("tags", [])))
            existing = [
                self.file_path(ctx, rec, rel).relative_to(ex.exp_dir(ctx, rec).resolve()).as_posix()
                for rel in args.get("existing_paths", [])
            ]
            if not upload_sources and not existing:
                raise WebError("请选择要上传或关联的文件")
            proc_conditions.attach_files(ctx, rec, args["cond_id"], upload_sources=upload_sources, existing_paths=existing)
            for upload_id in args.get("upload_ids", []):
                self.discard_upload(upload_id, rec["id"])
        elif operation == "conditions.detach":
            proc_conditions.detach_file(ctx, rec, args["cond_id"], args["path"])
        elif operation == "conditions.status":
            proc_conditions.update_status(ctx, rec, args["cond_id"], args["status"])
        elif operation == "conditions.image":
            proc_conditions.update_image(ctx, rec, args["cond_id"], args["path"],
                                         caption=args.get("caption"), set_cover=args.get("set_cover", False))
        elif operation == "conditions.reorder":
            proc_conditions.reorder(ctx, rec, args["order"])
        elif operation == "conditions.delete":
            proc_conditions.delete_condition(ctx, rec, args["cond_id"])
        elif operation == "conditions.export":
            export_id = uuid.uuid4().hex
            ext = args["format"]
            target = ctx.report_dir / f"conditions-{rec['id']}-{datetime.now():%Y%m%d-%H%M%S}-{export_id[:6]}.{ext}"
            res = proc_conditions.export_table(ctx, rec, ext, output=target, cond_ids=args.get("cond_ids"))
            output = res["path"]
            write_json(self.exports / f"{export_id}.json", {"path": output.relative_to(ctx.report_dir).as_posix(), "name": output.name})
            return {"id": export_id, "name": output.name, "format": res["format"], "count": res["count"],
                    "url": f"/api/report?id={export_id}", "markdown": res["markdown"]}
        elif operation == "measurements.save_run":
            folder = ex.exp_dir(ctx, rec)
            meta = ex.load_meta(folder) or {}
            groups = list(meta.get("measurement_groups") or [])
            group_idx = next((i for i, g in enumerate(groups) if g.get("id") == args["group_id"]), None)
            if group_idx is None:
                raise WebError("仪器记录不存在，请刷新后重试", status=404, code="NOT_FOUND")
            group = dict(groups[group_idx])
            runs = list(group.get("runs") or [])
            run_id = args.get("run_id") or uuid.uuid4().hex
            existing_run = next((r for r in runs if r.get("id") == run_id), None)
            file_entries = []
            seen_paths = set()
            for rel in args.get("existing_paths", []):
                norm_rel = self.file_path(ctx, rec, rel).relative_to(folder.resolve()).as_posix()
                if norm_rel not in seen_paths:
                    seen_paths.add(norm_rel)
                    file_entries.append({"path": norm_rel, "name": Path(norm_rel).name})
            uploaded_ids = list(args.get("upload_ids", []))
            if uploaded_ids:
                from .importer import portable_name
                file_tags = dict(meta.get("file_tags") or {})
                auto_tags = normalize_tags([group.get("name", ""), args["name"].strip()])
                for upload_id in uploaded_ids:
                    info, src_path = self.upload_manifest(upload_id, rec["id"])
                    sub = "03_figures" if file_kind(src_path) == "image" else "01_raw"
                    dest_dir = folder / sub / "measurements" / run_id[:8]
                    dest_dir.mkdir(parents=True, exist_ok=True)
                    base = portable_name(info.get("name") or src_path.name)
                    dest = dest_dir / base
                    stem, suf = Path(base).stem, Path(base).suffix
                    counter = 2
                    while dest.exists():
                        dest = dest_dir / f"{stem}_{counter}{suf}"
                        counter += 1
                    tmp = dest.with_name(f".{dest.name}.part")
                    try:
                        shutil.copy2(src_path, tmp)
                        tmp.replace(dest)
                    finally:
                        tmp.unlink(missing_ok=True)
                    rel = dest.relative_to(folder).as_posix()
                    if rel not in seen_paths:
                        seen_paths.add(rel)
                        file_entries.append({"path": rel, "name": dest.name})
                    merged_tags = normalize_tags([*(info.get("tags") or []), *auto_tags])
                    if merged_tags:
                        file_tags[rel] = merged_tags
                meta["file_tags"] = file_tags
            run_obj = {
                "id": run_id,
                "name": args["name"].strip(),
                "measured_at": args["measured_at"],
                "operator": (args.get("operator") or "").strip(),
                "params": args.get("params") or {},
            }
            if file_entries:
                run_obj["files"] = file_entries
            if existing_run is not None:
                runs = [run_obj if r.get("id") == run_id else r for r in runs]
            else:
                runs.append(run_obj)
            group["runs"] = runs
            groups[group_idx] = group
            meta["measurement_groups"] = normalize_measurements(groups)
            meta["updated_at"] = now_iso()
            ex.record_history(
                ctx, meta, "measurement_save",
                f'{group.get("name", "")} · {run_obj["name"]}（{len(run_obj["params"])} 项参数，{len(file_entries)} 个结果文件）',
                ts=meta["updated_at"],
            )
            ex.save_meta(folder, meta)
            ex.log_event(ctx, "measurement_save", rec["id"], f'{group.get("name", "")} · {run_obj["name"]}')
            for upload_id in uploaded_ids:
                self.discard_upload(upload_id, rec["id"])
        elif operation == "experiments.scan":
            folder = ex.exp_dir(ctx, rec)
            ex.scan_files(ctx, folder, ex.load_meta(folder), detect_external=True)
        else:
            raise WebError("不支持的操作")
        self.refresh(ctx, rec)
        return self.experiment(ctx, rec["id"])

    def _package_files_zip(self, exp_id, paths, *, progress=None, cancel=None):
        stored_exts = {
            ".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".heif",
            ".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm",
            ".zip", ".gz", ".bz2", ".xz", ".7z", ".rar",
            ".xlsx", ".docx", ".pptx", ".pdf",
        }
        with self.context() as ctx:
            rec = self.record(ctx, exp_id)
            folder = ex.exp_dir(ctx, rec).resolve()
            targets = []
            seen = set()
            for rel in paths:
                resolved = self.file_path(ctx, rec, rel)
                arcname = resolved.relative_to(folder).as_posix()
                if arcname not in seen:
                    seen.add(arcname)
                    targets.append((resolved, arcname))
            if not targets:
                raise WebError("未找到可打包的有效文件")
            safe_exp = portable_name(rec["id"])
        # 清理较旧的临时打包文件，最多保留最近 10 份。
        old_zips = sorted(self.exports.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)
        for stale in old_zips[10:]:
            stale.unlink(missing_ok=True)
        export_id = uuid.uuid4().hex
        zip_name = f"{safe_exp}-files-{datetime.now():%Y%m%d-%H%M%S}-{export_id[:6]}.zip"
        dest = self.exports / zip_name
        tmp = self.exports / f".{zip_name}.part"
        total = len(targets)
        try:
            with zipfile.ZipFile(tmp, "w", allowZip64=True) as zf:
                for idx, (src, arcname) in enumerate(targets, 1):
                    if cancel and cancel.is_set():
                        return {"cancelled": True}
                    if progress:
                        progress(idx - 1, total, f"正在打包 {idx}/{total}：{src.name}")
                    method = zipfile.ZIP_STORED if src.suffix.lower() in stored_exts else zipfile.ZIP_DEFLATED
                    zf.write(src, arcname=arcname, compress_type=method)
            if cancel and cancel.is_set():
                return {"cancelled": True}
            tmp.replace(dest)
        finally:
            tmp.unlink(missing_ok=True)
        write_json(self.exports / f"{export_id}.json", {"scope": "exports", "path": zip_name, "name": zip_name})
        return {
            "id": export_id,
            "name": zip_name,
            "count": total,
            "bytes": dest.stat().st_size,
            "url": f"/api/report?id={export_id}",
        }

    def export_path(self, export_id):
        if not re.fullmatch(r"[a-f0-9]{32}", export_id):
            raise WebError("导出编号无效")
        info = read_json(self.exports / f"{export_id}.json", None)
        if not info:
            raise WebError("导出文件不存在", status=404)
        if info.get("scope") == "exports":
            path = self.exports / info["path"]
            if not inside(path, self.exports) or not path.is_file():
                raise WebError("导出文件丢失或路径无效", status=404)
            return path
        with self.context() as ctx:
            path = ctx.report_dir / info["path"]
            if not inside(path, ctx.report_dir) or not path.is_file():
                raise WebError("导出文件丢失或路径无效", status=404)
        return path

    def close(self):
        with self.guard:
            self.closed = True
            for event in self.active.values():
                event.set()
        self.executor.shutdown(wait=True)
        self.instance_lock.release()
