"use strict";

const $ = (id) => document.getElementById(id);
const escapeHTML = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );
const e = escapeHTML;
function scientificHTML(value, depth = 0) {
  const text = String(value ?? "");
  if (depth >= 6) return e(text);
  const pairs = new Map(),
    stack = [];
  for (let position = 0; position < text.length; position++) {
    if (text[position] === "{") stack.push(position);
    else if (text[position] === "}" && stack.length)
      pairs.set(stack.pop(), position);
  }
  let result = "",
    start = 0,
    index = 0;
  while (index < text.length - 1) {
    if (
      (text[index] === "_" || text[index] === "^") &&
      text[index + 1] === "{"
    ) {
      const closing = pairs.get(index + 1);
      if (closing !== undefined) {
        const end = closing + 1;
        const tag = text[index] === "_" ? "sub" : "sup";
        result +=
          e(text.slice(start, index)) +
          `<${tag}>` +
          scientificHTML(text.slice(index + 2, end - 1), depth + 1) +
          `</${tag}>`;
        start = index = end;
        continue;
      }
    }
    index++;
  }
  return result + e(text.slice(start));
}
function notesHTML(value) {
  const parts = String(value ?? "").split("**");
  let result = scientificHTML(parts[0]);
  for (let index = 1; index < parts.length; index += 2) {
    result +=
      index + 1 < parts.length && parts[index]
        ? `<strong>${scientificHTML(parts[index])}</strong>${scientificHTML(parts[index + 1])}`
        : scientificHTML("**" + parts.slice(index, index + 2).join("**"));
  }
  return result;
}
function setupScientificInputs() {
  document
    .querySelectorAll("[data-scientific]:not([data-scientific-ready])")
    .forEach((input) => {
      input.dataset.scientificReady = "1";
      const wrapper = document.createElement("div");
      wrapper.className = "scientific-editor";
      input.before(wrapper);
      wrapper.append(input);
      const label =
        input.getAttribute("aria-label") ||
        document.querySelector(`label[for="${input.id}"]`)?.textContent ||
        "文字";
      const toolbar = document.createElement("div");
      toolbar.className = "scientific-toolbar";
      toolbar.innerHTML = `<button type="button" data-script="sub" aria-label="${e(label)}：下标">x<sub>2</sub> 下标</button><button type="button" data-script="sup" aria-label="${e(label)}：上标">x<sup>2</sup> 上标</button>`;
      if (input.hasAttribute("data-rich-notes"))
        toolbar.insertAdjacentHTML(
          "beforeend",
          `<button type="button" data-script="bold" aria-label="${e(label)}：加粗"><strong>B</strong> 加粗</button>`,
        );
      const preview = document.createElement("div");
      preview.className = "scientific-preview";
      preview.setAttribute("aria-label", label + "：预览");
      const update = () => {
        preview.innerHTML = input.hasAttribute("data-rich-notes")
          ? notesHTML(input.value)
          : scientificHTML(input.value);
        preview.hidden = !input.value;
      };
      toolbar.addEventListener("click", (event) => {
        const button = event.target.closest("[data-script]");
        if (!button) return;
        const start = input.selectionStart ?? input.value.length,
          end = input.selectionEnd ?? start;
        const selected = input.value.slice(start, end),
          marker = button.dataset.script === "sub" ? "_" : "^";
        input.setRangeText(
          button.dataset.script === "bold"
            ? "**" + selected + "**"
            : marker + "{" + selected + "}",
          start,
          end,
          "end",
        );
        input.focus();
        input.setSelectionRange(start + 2, start + 2 + selected.length);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      input.addEventListener("input", update);
      wrapper.append(toolbar, preview);
      update();
    });
}
const iconPaths = {
  overview:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  flask:
    '<path d="M9 3h6m-5 0v7l-6 9a1.3 1.3 0 0 0 1 2h14a1.3 1.3 0 0 0 1-2l-6-9V3M7 15h10"/>',
  folder:
    '<path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>',
  shield:
    '<path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  link: '<path d="m9 15 6-6m-8 4-2 2a4 4 0 0 0 6 6l3-3m-1-11 2-2a4 4 0 0 1 6 6l-3 3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  back: '<path d="M19 12H5m5-5-5 5 5 5"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  file: '<path d="M14 3H5v18h14V8Zm0 0v6h5M8 13h8M8 17h6"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 6-6 5 5 3-3 4 4"/>',
  video:
    '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3Z"/>',
  edit: '<path d="m15 4 5 5M4 20l4-1L20 7a2 2 0 0 0-4-4L4 15ZM4 20h16"/>',
  tag: '<path d="m3 3 9 1 9 9-8 8-9-9Z"/><circle cx="8" cy="8" r="1"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  note: '<path d="M4 3h16v18H4Zm4 5h8m-8 4h8m-8 4h5"/>',
  target:
    '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  archive: '<path d="M3 3h18v5H3Zm2 5v13h14V8m-10 4h6"/>',
  refresh: '<path d="M20 8a8 8 0 1 0 0 9M20 3v6h-6"/>',
  export: '<path d="M14 3h7v7m0-7L10 14M9 4H4v17h17v-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.1"/>',
  settings:
    '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
};
iconPaths.theme =
  '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16Z"/>';
iconPaths.pin = '<path d="m16 3 5 5-4 1-3 5-4-4 5-3Z M12 12l-7 7"/>';
iconPaths.copy =
  '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>';
iconPaths.grid =
  '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>';
iconPaths.list =
  '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>';
iconPaths.compare =
  '<rect x="3" y="4" width="7" height="16" rx="1.5"/><rect x="14" y="4" width="7" height="16" rx="1.5"/>';
iconPaths.sparkles =
  '<path d="m12 3 1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8Zm7 11 .9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9ZM5 15l.9 2.1L8 18l-2.1.9L5 21l-.9-2.1L2 18l2.1-.9Z"/>';
iconPaths.star =
  '<path d="m12 3 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5L2.6 9.8l6.5-.9Z"/>';
iconPaths.chevronLeft = '<path d="m15 18-6-6 6-6"/>';
iconPaths.chevronRight = '<path d="m9 18 6-6-6-6"/>';
iconPaths.zoom =
  '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>';
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${iconPaths[name] || iconPaths.file}</svg>`;
document.querySelectorAll("[data-icon]").forEach((el) => {
  el.innerHTML = icon(el.dataset.icon);
});
const statuses = {
  running: "进行中",
  done: "已完成",
  planned: "计划中",
  aborted: "已中止",
  archived: "已归档",
};
const operationNames = {
  "experiments.create": "新建实验",
  "experiments.update": "保存实验",
  "experiments.archive": "归档 / 恢复",
  "experiments.bulk_archive": "批量归档 / 取消归档",
  "experiments.transfer": "转移实验到工作空间",
  "experiments.delete": "删除实验",
  "experiments.duplicate": "复制实验",
  "experiments.batch": "按模板批量生成",
  "experiments.groups": "批量编组",
  "groups.rename": "重命名实验分组",
  "groups.dissolve": "解散实验分组",
  "notes.add": "追加日志",
  "notes.references": "修改日志引用",
  "steps.add": "记录步骤",
  "steps.update": "修改步骤",
  "files.import": "导入文件",
  "files.tags": "更新文件标签",
  "files.remove": "删除文件",
  "experiments.scan": "扫描文件",
  "experiments.verify": "校验实验",
  "backup.create": "创建备份",
  "backup.restore": "恢复备份到新目录",
  "backup.restore_inplace": "从备份恢复到当前库",
  "nas.sync": "同步到 NAS",
  "reports.export": "导出台账",
  "files.export": "打包下载文件",
  "uploads.discard": "清理暂存",
  "conditions.save": "保存工艺条件",
  "conditions.batch": "批量生成工艺条件",
  "conditions.attach": "上传并关联条件资料",
  "conditions.detach": "移出条件关联文件",
  "conditions.status": "更新工艺条件状态",
  "conditions.image": "更新条件图片信息",
  "conditions.reorder": "调整工艺条件顺序",
  "conditions.delete": "删除工艺条件",
  "conditions.export": "导出工艺条件表格",
  "measurements.save_run": "保存测量记录",
};
const eventNames = {
  from_template: "由模板创建",
  create: "新建实验",
  edit: "更新实验",
  gui_import: "导入资料",
  add: "添加文件",
  step_add: "记录步骤",
  step_edit: "修改步骤",
  note: "追加日志",
  note_references: "修改日志引用",
  backup: "创建备份",
  archive: "归档实验",
  unarchive: "恢复实验",
  transfer_in: "转入工作空间",
  transfer_out: "转出工作空间",
  delete: "删除实验",
  restore: "从备份恢复",
  nas_sync: "同步 NAS",
  rm: "删除文件",
  scan: "扫描文件",
  condition_save: "工艺条件更新",
  condition_batch: "批量生成工艺条件",
  condition_attach: "条件关联资料",
  condition_detach: "条件移出资料",
  condition_status: "条件状态变更",
  condition_reorder: "条件顺序调整",
  condition_delete: "删除工艺条件",
  direct_write: "直写文件检测",
  file_tags: "修改文件标签",
  measurement_save: "记录测量",
};
const conditionStatusInfo = {
  best: { label: "最优", short: "★ 最优", cls: "best" },
  ok: { label: "合格", short: "✓ 合格", cls: "ok" },
  tuning: { label: "调试中", short: "● 调试中", cls: "tuning" },
  pending: { label: "待测", short: "○ 待测", cls: "pending" },
  failed: { label: "失败", short: "✕ 失败", cls: "failed" },
};
function readLocalPref(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}
function saveLocalPref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}
const pendingStatuses = new Set(["queued", "running"]);
const state = {
  session: null,
  view: "overview",
  expId: "",
  tab: "conditions",
  meta: null,
  files: [],
  listQuery: "",
  status: "",
  archived: false,
  page: 0,
  activePage: 0,
  fileQuery: "",
  fileRole: "",
  filePage: 0,
  fileViewMode: readLocalPref("expvault.web.file-view", "grid"),
  selected: new Set(),
  experimentSelection: new Set(),
  experimentLabels: new Map(),
  groupFilter: "",
  jobs: new Map(),
  watchers: new Map(),
  generation: 0,
  dialog: null,
  queue: [],
  uploadXHR: null,
  parametersExpanded: false,
  parameterExpId: "",
  condStatusFilter: "",
  condQuery: "",
  condSort: "",
  condLayout: readLocalPref("expvault.web.cond-layout", "grid-3"),
  condCompare: new Set(),
  condActiveImage: new Map(),
  condPasteTarget: "",
  historyActorFilter: "",
  backupScopeMode: "all",
  backupSelectedWorkspaces: null,
};
let token =
  location.hash.slice(1) || sessionStorage.getItem("expvault.web.token") || "";
if (location.hash)
  history.replaceState(null, "", location.pathname + location.search);
if (token) sessionStorage.setItem("expvault.web.token", token);

function size(value) {
  let n = Number(value) || 0;
  for (const unit of ["B", "KB", "MB", "GB", "TB"]) {
    if (n < 1024 || unit === "TB")
      return `${n < 10 && unit !== "B" ? n.toFixed(1) : Math.round(n)} ${unit}`;
    n /= 1024;
  }
}
function date(value, time = false) {
  if (!value) return "—";
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return String(value);
  return time
    ? d.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : String(value).slice(0, 10);
}
function tags(value) {
  return [
    ...new Set(
      String(value || "")
        .split(/[,，;；\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}
const tagHTML = (values) =>
  (values || [])
    .map((t) => `<span class="tag" title="${e(t)}">${e(t)}</span>`)
    .join("");
const badge = (status) =>
  `<span class="badge ${Object.hasOwn(statuses, status) ? status : "planned"}">${e(statuses[status] || status)}</span>`;
function kind(path) {
  if (
    /\.(jpe?g|png|heic|heif|gif|webp|bmp|tiff?|dng|raw|cr2|nef|arw)$/i.test(
      path,
    )
  )
    return "图片";
  if (/\.(mov|mp4|m4v|avi|mkv|mts|m2ts|3gp|webm)$/i.test(path)) return "视频";
  return "数据";
}
const kindIcon = (path) =>
  icon(
    kind(path) === "图片" ? "image" : kind(path) === "视频" ? "video" : "file",
  );
function uuid() {
  const data = new Uint8Array(16);
  crypto.getRandomValues(data);
  return Array.from(data, (v) => v.toString(16).padStart(2, "0")).join("");
}
function query(values) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values))
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  return params.toString();
}
const fileURL = (path, download = false, expId = state.expId) =>
  "/api/file?" +
  query({ exp_id: expId, path, download: download ? "1" : undefined });
const toast = (message, error = false) => {
  const el = document.createElement("div");
  el.className = "toast" + (error ? " error" : "");
  el.textContent = message;
  $("toasts").append(el);
  setTimeout(() => el.remove(), 6500);
};
function errorText(error) {
  return error?.message || "请求未完成，请检查连接后重试";
}
async function api(path, options = {}) {
  const headers = {
    "X-Expvault-Request": "1",
    ...(token ? { Authorization: "Bearer " + token } : {}),
    ...(options.headers || {}),
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/" + path, {
    ...options,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "操作未完成");
    error.code = result.code;
    error.data = result.data;
    error.status = response.status;
    throw error;
  }
  return result;
}

function routeFromURL() {
  const p = new URLSearchParams(location.search);
  state.view = [
    "overview",
    "experiments",
    "experiment",
    "files",
    "backups",
    "sync",
  ].includes(p.get("view"))
    ? p.get("view")
    : "overview";
  state.expId = p.get("exp_id") || "";
  state.tab = ["conditions", "summary", "steps", "files", "history"].includes(
    p.get("tab"),
  )
    ? p.get("tab")
    : "conditions";
}
function navigate(view, expId = "", tab = "conditions", replace = false) {
  if (view !== "experiments") clearExperimentSelection();
  if (expId !== state.expId) {
    state.condStatusFilter = "";
    state.condQuery = "";
    state.condSort = "";
    state.condCompare.clear();
    state.condActiveImage.clear();
    state.condPasteTarget = "";
    state.historyActorFilter = "";
  }
  state.view = view;
  state.expId = expId;
  state.tab = tab;
  state.page = 0;
  state.filePage = 0;
  state.fileQuery = "";
  state.fileRole = "";
  state.meta = null;
  const url =
    "/?" +
    query({ view, exp_id: expId, tab: tab === "conditions" ? undefined : tab });
  history[replace ? "replaceState" : "pushState"](null, "", url);
  closeMenu();
  renderPage({ focusHeading: true });
  window.scrollTo({ top: 0, behavior: "instant" });
}
window.addEventListener("popstate", () => {
  routeFromURL();
  closeMenu();
  renderPage({ focusHeading: true });
});
// The dialog is mobile-only; the same sidebar returns to its desktop landmark.
const sidebarHome = document.createComment("sidebar home");
$("sidebar").before(sidebarHome);
const mobileNavigation = window.matchMedia("(max-width: 700px)");
function restoreSidebar() {
  if (sidebarHome.nextSibling !== $("sidebar")) sidebarHome.after($("sidebar"));
  $("menu-button").setAttribute("aria-expanded", "false");
}
function closeMenu() {
  if ($("navigation-drawer").open) $("navigation-drawer").close();
  restoreSidebar();
}
function applySidebarCollapsed(collapsed) {
  const app = $("app");
  const btn = $("sidebar-toggle");
  if (!app || !btn) return;
  app.classList.toggle("sidebar-collapsed", collapsed);
  btn.setAttribute("aria-expanded", String(!collapsed));
  btn.setAttribute("aria-label", collapsed ? "展开左侧栏" : "收起左侧栏");
  btn.title = collapsed ? "展开左侧栏（Ctrl+B）" : "收起左侧栏（Ctrl+B）";
  btn.innerHTML = icon(collapsed ? "chevronRight" : "chevronLeft");
}
applySidebarCollapsed(readLocalPref("expvault.web.sidebar-collapsed", "0") === "1");
$("sidebar-toggle")?.addEventListener("click", () => {
  const next = !$("app").classList.contains("sidebar-collapsed");
  applySidebarCollapsed(next);
  saveLocalPref("expvault.web.sidebar-collapsed", next ? "1" : "0");
});
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
    const tag = event.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) return;
    if (mobileNavigation.matches || $("editor").open) return;
    event.preventDefault();
    const next = !$("app").classList.contains("sidebar-collapsed");
    applySidebarCollapsed(next);
    saveLocalPref("expvault.web.sidebar-collapsed", next ? "1" : "0");
  }
});
$("menu-button").addEventListener("click", () => {
  if (!mobileNavigation.matches || $("navigation-drawer").open) return;
  $("navigation-content").append($("sidebar"));
  $("navigation-drawer").showModal();
  $("menu-button").setAttribute("aria-expanded", "true");
});
$("menu-close").addEventListener("click", closeMenu);
$("navigation-drawer").addEventListener("close", () => {
  if (!$("navigation-drawer").open) restoreSidebar();
});
$("navigation-drawer").addEventListener("cancel", (event) => {
  event.preventDefault();
  closeMenu();
});
$("navigation-drawer").addEventListener("click", (event) => {
  if (event.target === $("navigation-drawer")) closeMenu();
});
mobileNavigation.addEventListener("change", () => {
  const wasOpen = $("navigation-drawer").open;
  closeMenu();
  if (wasOpen && !mobileNavigation.matches)
    document.querySelector('.nav-item[aria-current="page"]')?.focus();
});
document.querySelector(".skip-link").addEventListener("click", (event) => {
  // Pairing uses the URL fragment, so skip navigation must not change it.
  event.preventDefault();
  ($("page-title") || $("content")).focus();
});
$("global-search").addEventListener("submit", (event) => {
  event.preventDefault();
  state.listQuery = $("global-query").value.trim();
  navigate("experiments");
});
$("tasks-toggle").addEventListener("click", () => {
  $("task-panel").hidden = !$("task-panel").hidden;
  renderTasks();
});
$("tasks-close").addEventListener("click", () => {
  $("task-panel").hidden = true;
});

async function boot() {
  try {
    state.session = await api("session", { method: "POST", body: "{}" });
    $("workspace-name").innerHTML = scientificHTML(
      state.session.workspace?.name || state.session.project,
    );
    $("workspace-name").title =
      state.session.workspace?.name || state.session.project;
    $("root-label").textContent = state.session.root;
    $("root-label").title = state.session.root;
    $("operator-avatar").textContent = (state.session.operator || "我").slice(
      0,
      1,
    );
    $("operator-avatar").title = state.session.operator || "本机使用者";
    if (state.session.storage) {
      $("sidebar").querySelector(".sidebar-tip strong").textContent =
        "资料保存在 NAS";
      $("sidebar").querySelector(".sidebar-tip p").textContent = state.session
        .storage.read_only
        ? "当前为只读查看。编辑请使用主机连接；共享断开后请先在系统中重新挂载。"
        : "当前为编辑主机。其他电脑可挂载同一共享，以只读方式查看。";
    }
    $("connection-label").textContent =
      location.hostname === "localhost" || location.hostname === "127.0.0.1"
        ? "本机工作台已连接"
        : "局域网工作台已连接";
    $("login").hidden = true;
    $("app").hidden = false;
    routeFromURL();
    await renderPage();
    restoreJobs();
  } catch (error) {
    $("login-message").textContent =
      error.status === 401
        ? errorText(error)
        : "暂时无法连接实验库，请确认电脑端的网页服务仍在运行。";
    $("login-form").hidden = false;
  }
}
$("login-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = $("access-link").value.trim();
  token = value.includes("#") ? value.slice(value.indexOf("#") + 1) : value;
  sessionStorage.setItem("expvault.web.token", token);
  boot();
});


function pageHeading(kicker, title, description, actions = "") {
  return `<div class="page-heading"><div><div class="eyebrow">${e(kicker)}</div><h1>${e(title)}</h1><p>${e(description)}</p></div><div class="heading-actions">${actions}</div></div>`;
}
function empty(title, description, action = "") {
  return `<div class="empty-state">${icon("flask")}<h3>${e(title)}</h3><p>${e(description)}</p>${action}</div>`;
}
const nasWriteActions = new Set([
  "new-experiment",
  "edit-experiment",
  "edit-parameters",
  "edit-status",
  "add-instrument",
  "edit-instrument",
  "delete-instrument",
  "add-measurement",
  "edit-measurement",
  "copy-measurement",
  "delete-measurement",
  "duplicate-experiment",
  "batch-experiments",
  "import",
  "phone-import",
  "add-step",
  "edit-step",
  "add-note",
  "note-references",
  "edit-file-tags",
  "delete-files",
  "delete-experiment",
  "archive",
  "toggle-archive-row",
  "bulk-archive",
  "bulk-unarchive",
  "transfer-experiment",
  "bulk-transfer",
  "scan",
  "backup",
  "backup-restore-inplace",
  "new-workspace",
  "bulk-add-groups",
  "bulk-remove-groups",
  "edit-experiment-groups",
  "rename-experiment-group",
  "dissolve-experiment-group",
  "add-condition",
  "edit-condition",
  "clone-condition",
  "batch-conditions",
  "seed-condition-from-params",
  "delete-condition",
  "condition-upload",
  "condition-pick",
  "condition-detach",
  "condition-move-prev",
  "condition-move-next",
  "condition-set-cover",
  "condition-save-caption",
  "quick-edit-findings",
  "inline-edit-field",
  "quick-files-upload",
]);
function nasReadOnly() {
  return !!state.session?.storage?.read_only;
}
function applyNASReadOnly() {
  if (!nasReadOnly()) return;
  document.querySelectorAll("[data-action]").forEach((control) => {
    if (nasWriteActions.has(control.dataset.action)) {
      control.disabled = true;
      control.title = "NAS 只读查看，请在编辑主机修改";
    }
  });
}
function nasBanner() {
  const storage = state.session?.storage;
  if (!storage) return "";
  return `<section class="nas-banner" aria-label="NAS 连接状态"><div><strong>${storage.read_only ? "NAS · 只读查看" : "NAS · 当前为编辑主机"}</strong><span class="nas-location">${e(storage.root)}</span><small>${storage.owner?.host ? "编辑主机：" + e(storage.owner.host) : "当前没有编辑主机"} · 资料直接从 NAS 读取</small></div>${button("nas-refresh", "刷新 NAS 资料", "refresh")}</section>`;
}

function button(action, label, name = "plus", attrs = "", primary = false) {
  return `<button type="button" class="button${primary ? " primary" : ""}" data-action="${action}" ${nasReadOnly() && nasWriteActions.has(action) ? 'disabled title="NAS 只读查看，请在编辑主机修改"' : ""} ${attrs}>${icon(name)}${e(label)}</button>`;
}

function openDialog(
  title,
  html,
  submit,
  { wide = false, kicker = "实验管理", label = "保存" } = {},
) {
  closeMenu();
  state.dialog?.cleanup?.();
  if ($("editor").open) $("editor").close();
  state.dialog = { submit, dirty: false };
  $("dialog-form").reset();
  $("dialog-title").textContent = title;
  $("dialog-kicker").textContent = kicker;
  $("dialog-content").innerHTML = html;
  $("dialog-error").hidden = true;
  $("dialog-submit").hidden = !submit;
  $("dialog-submit").textContent = label;
  $("dialog-submit").className = "button primary";
  $("dialog-submit").disabled = false;
  $("editor").classList.toggle("wide", wide);
  setupScientificInputs();
  $("editor").showModal();
  $("dialog-title").focus({ preventScroll: true });
}
function closeDialog(force = false) {
  if (!force && state.dialog?.dirty && !confirm("还有未保存的内容，确定关闭？"))
    return;
  if (state.uploadXHR) {
    toast("请先等待当前文件发送完成，或点击停止上传。", true);
    return;
  }
  state.dialog?.cleanup?.();
  $("editor").close();
  state.dialog = null;
  $("dialog-content").replaceChildren();
}
$("editor").addEventListener("cancel", (event) => {
  event.preventDefault();
  closeDialog();
});
$("dialog-form").addEventListener("input", (event) => {
  if (event.target.matches("[data-theme-select], [data-picker-filter]")) return;
  if (state.dialog) state.dialog.dirty = true;
});
$("dialog-form").addEventListener("change", (event) => {
  if (event.target.matches("[data-theme-select], [data-picker-filter]")) return;
  if (state.dialog) state.dialog.dirty = true;
});
window.addEventListener("beforeunload", (event) => {
  if (state.dialog?.dirty || state.uploadXHR) {
    event.preventDefault();
    event.returnValue = "";
  }
});
$("dialog-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const dialog = state.dialog;
  const submit = dialog?.submit;
  if (!submit) return;
  const control = $("dialog-submit"),
    label = control.textContent;
  control.disabled = true;
  control.textContent = "正在处理…";
  $("dialog-error").hidden = true;
  const submitted = new FormData($("dialog-form"));
  const frozen = dialog.freezeOnSubmit
    ? [
        ...$("dialog-content").querySelectorAll("input,select,textarea,button"),
      ].map((node) => [node, node.disabled])
    : [];
  frozen.forEach(([node]) => (node.disabled = true));
  try {
    await submit(submitted);
  } catch (error) {
    if (state.dialog === dialog) {
      $("dialog-error").textContent = errorText(error);
      $("dialog-error").hidden = false;
    } else toast(errorText(error), true);
  } finally {
    if (state.dialog === dialog) {
      frozen.forEach(([node, disabled]) => (node.disabled = disabled));
      control.disabled = false;
      control.textContent = label;
    }
  }
});
function field(
  name,
  label,
  value = "",
  { type = "text", wide = false, required = false, hint = "", rows = 3 } = {},
) {
  const scientific = [
    "title",
    "workspace_name",
    "workspace_project",
    "instrument_name",
    "instrument_model",
    "measurement_name",
    "device",
    "purpose",
    "conditions",
    "results",
    "conclusion",
    "notes",
    "text",
  ].includes(name)
    ? "data-scientific"
    : "";
  return `<div class="form-field ${wide ? "wide" : ""}"><label for="field-${name}">${label}${required ? " *" : ""}</label>${type === "textarea" ? `<textarea ${scientific} ${name === "notes" ? "data-rich-notes" : ""} id="field-${name}" name="${name}" rows="${rows}">${e(value)}</textarea>` : `<input ${scientific} id="field-${name}" name="${name}" type="${type}" value="${e(value)}" ${required ? "required" : ""} ${name === "title" ? 'maxlength="256"' : ""}>`}${hint ? `<p class="field-hint">${e(hint)}</p>` : ""}</div>`;
}
