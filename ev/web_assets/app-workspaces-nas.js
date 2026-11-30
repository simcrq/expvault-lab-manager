"use strict";

async function openWorkspaces() {
  const data = await api("workspaces");
  const canSyncNAS = state.session?.local_controls && !state.session?.storage;
  openDialog(
    "项目工作空间",
    `<div class="workspace-intro"><p>每个工作空间是一份独立的实验库，全库备份与 NAS 同步可一次覆盖全部工作空间。</p><div class="toolbar-group">${canSyncNAS ? button("nas-sync-open", "同步到 NAS", "refresh") : ""}${button("new-workspace", "新建工作空间", "plus", "", true)}</div></div><div class="workspace-list" role="list">${data.items.map((item) => `<article class="workspace-item ${item.id === data.current ? "current" : ""}" role="listitem"><div class="workspace-item-title"><span class="type-icon">${icon("folder")}</span><div><h3>${scientificHTML(item.name)}</h3><small>${e(item.project || "未设置默认课题")}${item.operator ? " · " + e(item.operator) : ""}</small></div>${item.id === data.current ? '<span class="badge running">当前空间</span>' : ""}</div><p class="workspace-path">${e(item.root)}</p>${!item.available ? `<p class="reference-warning">${e(item.error)}</p>` : ""}<footer><span>${item.id === "default" ? "原有实验库" : "独立实验库"}${item.created_at ? " · " + e(date(item.created_at)) : ""}</span><button type="button" class="button small ${item.id === data.current ? "" : "primary"}" data-action="select-workspace" data-id="${e(item.id)}" ${item.available ? "" : "disabled"}>${item.id === data.current ? "继续使用" : "进入工作空间"}</button></footer></article>`).join("")}</div><p class="field-hint">切换后，已开始的后台任务和手机接收会话继续在原空间运行。切回原空间可查看结果。</p>`,
    null,
    { wide: true, kicker: "独立项目与实验资料" },
  );
}
async function enterWorkspace(id) {
  if (state.uploadXHR)
    throw new Error("请先等待当前文件发送完成或停止发送，再切换工作空间");
  if (state.workspaceSwitching) return;
  const dialog = state.dialog;
  state.workspaceSwitching = true;
  try {
    const result = await api("workspaces/select", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
    if (state.dialog !== dialog) {
      toast("工作空间已准备，可从列表重新进入");
      return;
    }
    if (!closeWorkspaceDialog()) return;
    if (id === state.session.workspace?.id) {
      toast("正在使用此工作空间");
      return;
    }
    const target = new URL(result.url);
    target.searchParams.set("theme", $("theme-select").value);
    location.assign(target.href);
  } finally {
    state.workspaceSwitching = false;
  }
}
function closeWorkspaceDialog() {
  closeDialog(true);
  return !$("editor").open;
}
function openWorkspaceCreator() {
  openDialog(
    "新建工作空间",
    `<p class="prose">为新项目建立空的实验库，实验与资料从这里分别管理。</p><div class="form-grid workspace-create-form">${field("workspace_name", "工作空间名称", "", { required: true, wide: true, hint: "例如：二维材料器件 / 电化学测试；名称最多 80 字。" })}${field("workspace_project", "默认课题", "", { wide: true, hint: "留空时使用工作空间名称。" })}${field("workspace_operator", "默认操作人", state.session.operator, { wide: true })}</div>`,
    async (form) => {
      const dialog = state.dialog;
      const item = await api("workspaces", {
        method: "POST",
        body: JSON.stringify({
          name: String(form.get("workspace_name")).trim(),
          project: String(form.get("workspace_project") || "").trim(),
          operator: String(form.get("workspace_operator") || "").trim(),
        }),
      });
      if (state.dialog !== dialog) {
        toast("工作空间已创建，可在列表中进入");
        return;
      }
      await enterWorkspace(item.id);
    },
    { wide: false, label: "创建并进入", kicker: "新的项目，独立的实验库" },
  );
  $("field-workspace_name").maxLength = 80;
  $("field-workspace_project").maxLength = 256;
  $("field-workspace_operator").maxLength = 256;
}


async function openNASLibraries() {
  const data = await api("nas/libraries");
  const isLocal = !state.session?.storage;
  openDialog(
    "NAS 实验库",
    `<p class="prose">先在系统中挂载 NAS 共享文件夹，再选择连接方式或将本机的工作空间和实验同步到 NAS。一台电脑负责编辑，其他电脑可只读查看同一份资料。</p><div class="nas-library-actions">${button("nas-connect", "连接 NAS 文件夹", "plus", "", true)}${isLocal ? button("nas-sync-open", "同步本机到 NAS", "refresh") : ""}${data.home_url && new URL(data.home_url).origin !== location.origin ? `<a class="button" href="${e(data.home_url)}">返回起始实验库</a>` : ""}</div><div class="nas-connections">${data.items.length ? data.items.map((item) => `<article class="nas-connection"><h3>${scientificHTML(item.name)}</h3><p>${e(item.root)}</p><small>${item.available ? "共享目录可访问" : "共享暂不可访问，请先重新挂载"}</small><div class="toolbar-group">${button("nas-open", "只读打开", "folder", `data-id="${e(item.id)}" data-mode="viewer" ${item.available ? "" : "disabled"}`)}${button("nas-open", "作为编辑主机打开", "edit", `data-id="${e(item.id)}" data-mode="writer" ${item.available ? "" : "disabled"}`)}${isLocal ? button("nas-sync-open", "同步到此 NAS", "refresh", `data-id="${e(item.id)}" ${item.available ? "" : "disabled"}`) : ""}</div></article>`).join("") : '<p class="field-hint">当前电脑还没有保存 NAS 连接。连接记录仅保存在这台电脑。</p>'}</div>`,
    null,
    { wide: true, kicker: "系统已挂载的共享目录" },
  );
}
async function openNASSync(preset = {}) {
  if (state.session?.storage)
    throw new Error("当前已直接打开 NAS 实验库，请返回本机实验库再执行同步到 NAS");
  const [libs, syncInfo] = await Promise.all([
    api("nas/libraries"),
    api("nas/sync/status"),
  ]);
  const saved = libs.items || [];
  const workspaces = syncInfo.workspaces || [];
  const initialConn =
    preset.connection_id && saved.some((item) => item.id === preset.connection_id)
      ? preset.connection_id
      : saved.find((item) => item.available)?.id || "__custom__";
  const last = syncInfo.last;
  const lastBanner = last
    ? `<div class="alert">${icon("info")}上次 NAS 同步：${e(date(last.synced_at, true))} · 目标 ${e(last.nas_root)}（推送 ${last.experiments_pushed || 0} 个实验 / 拉取 ${last.experiments_pulled || 0} 个实验）</div>`
    : "";

  openDialog(
    "同步本机工作空间与实验到 NAS",
    `${lastBanner}
    <p class="prose">将本机实验库中的工作空间和实验（含工艺参数条件、图片、原始文件与步骤日志）增量同步到挂载的 NAS 实验库。其他电脑可直接通过「NAS 实验库」打开查看。</p>
    <div class="form-grid">
      <div class="form-field wide">
        <label for="nas-sync-source">目标 NAS 实验库</label>
        <select id="nas-sync-source" name="nas_source" data-picker-filter>
          ${saved.map((item) => `<option value="${e(item.id)}" ${initialConn === item.id ? "selected" : ""}>${e(item.name)} · ${e(item.root)}${item.available ? "" : "（暂不可访问）"}</option>`).join("")}
          <option value="__custom__" ${initialConn === "__custom__" ? "selected" : ""}>手动填写 NAS 挂载目录…</option>
        </select>
      </div>
      <div id="nas-sync-custom-fields" class="wide form-grid" ${initialConn === "__custom__" ? "" : "hidden"}>
        ${field("nas_sync_root", "NAS 挂载目录路径", preset.nas_root || "", { wide: true, hint: "Windows 粘贴网络驱动器或共享文件夹完整路径（如 Z:\\实验库 或 \\\\NAS\\Lab\\ExpVault）；Mac 如 /Volumes/共享/实验库。" })}
        ${field("nas_sync_name", "NAS 连接名称（可选）", "", { wide: true, hint: "留空沿用实验库名称；同步完成后会自动记住此连接。" })}
        <label class="checkbox-label wide"><input type="checkbox" name="nas_sync_initialize" checked>若该目录尚未初始化，自动初始化为 NAS 实验库</label>
      </div>
      <div class="form-field wide">
        <label for="nas-sync-direction">同步方向</label>
        <select id="nas-sync-direction" name="direction" data-picker-filter>
          <option value="push" selected>推送到 NAS（本机 → NAS，不删除 NAS 已有实验）</option>
          <option value="both">双向合并同步（本机 ⇄ NAS，互相补充并合并记录）</option>
          <option value="pull">从 NAS 拉取（NAS → 本机，补充或更新本机实验）</option>
        </select>
      </div>
      <div class="form-field wide">
        <label for="nas-sync-policy">冲突与更新策略</label>
        <select id="nas-sync-policy" name="overwrite_policy" data-picker-filter>
          <option value="newer" selected>智能合并（推荐：保留较新版本，合并工艺条件/步骤，双向文件冲突保留副本）</option>
          <option value="missing_only">仅补充缺失项（只复制目标缺少的工作空间、实验和文件，绝不覆盖已有文件）</option>
          <option value="source">以源端为准覆盖已改动文件（不删除目标独有实验）</option>
        </select>
      </div>
      <div class="form-field wide">
        <div class="nas-ws-header">
          <label>选择同步的工作空间（共 ${workspaces.length} 个）</label>
          <button type="button" class="text-button" id="nas-ws-toggle-all">全选 / 取消</button>
        </div>
        <div class="nas-ws-checklist">
          ${workspaces
            .map(
              (ws) =>
                `<label class="checkbox-label"><input type="checkbox" name="ws_id" value="${e(ws.id)}" ${ws.available ? "checked" : "disabled"}><span>${scientificHTML(ws.name)}${ws.id === "default" ? "（默认）" : ""}${ws.available ? "" : "（不可用）"}</span></label>`,
            )
            .join("")}
        </div>
      </div>
    </div>`,
    async (form) => {
      const dialog = state.dialog;
      const source = String(form.get("nas_source") || "__custom__");
      const wsIds = form.getAll("ws_id").map(String).filter(Boolean);
      if (!wsIds.length) throw new Error("请至少勾选一个工作空间");
      const payload = {
        direction: String(form.get("direction") || "push"),
        overwrite_policy: String(form.get("overwrite_policy") || "newer"),
        workspace_ids: wsIds,
      };
      if (source === "__custom__") {
        const rootPath = String(form.get("nas_sync_root") || "").trim();
        if (!rootPath) throw new Error("请填写 NAS 挂载目录的完整路径");
        payload.nas_root = rootPath;
        const nameVal = String(form.get("nas_sync_name") || "").trim();
        if (nameVal) payload.name = nameVal;
        payload.initialize = form.has("nas_sync_initialize");
      } else {
        payload.connection_id = source;
      }
      const preview = await api("nas/sync/preview", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (state.dialog !== dialog) return;
      openNASSyncConfirm(payload, preview);
    },
    { wide: true, label: "预览同步差异", kicker: "本机 ⇄ NAS 同步" },
  );
  const controller = new AbortController();
  state.dialog.cleanup = () => controller.abort();
  $("nas-sync-source").addEventListener(
    "change",
    () => {
      $("nas-sync-custom-fields").hidden = $("nas-sync-source").value !== "__custom__";
    },
    { signal: controller.signal },
  );
  $("nas-ws-toggle-all").addEventListener(
    "click",
    () => {
      const boxes = [...document.querySelectorAll('input[name="ws_id"]:not(:disabled)')];
      const allChecked = boxes.every((b) => b.checked);
      boxes.forEach((b) => (b.checked = !allChecked));
    },
    { signal: controller.signal },
  );
}
function openNASSyncConfirm(payload, preview) {
  const dirLabels = {
    push: "推送到 NAS（本机 → NAS）",
    both: "双向合并同步（本机 ⇄ NAS）",
    pull: "从 NAS 拉取（NAS → 本机）",
  };
  const busyWarn = preview.nas_writer_busy
    ? `<div class="alert warning">注意：NAS 当前正被编辑主机「${e(preview.nas_writer_owner?.host || "另一会话")}」占用。推送写入前请先关闭对方编辑会话，否则同步会被安全拦截。</div>`
    : "";
  const initNote = preview.will_initialize
    ? `<div class="alert">${icon("info")}目标目录尚未初始化，开始同步时会自动初始化为 NAS 实验库。</div>`
    : "";
  const expRows = [
    ...(preview.experiments_to_nas || []).map((item) => ({ ...item, dir: "→ NAS" })),
    ...(preview.experiments_to_local || []).map((item) => ({ ...item, dir: "→ 本机" })),
  ];
  const emptyNote =
    !preview.total_changes && !preview.will_initialize
      ? `<div class="alert success">本机与 NAS 在所选范围内已经完全一致（跳过 ${preview.files_skipped} 个相同文件），无需传输新数据。</div>`
      : "";

  openDialog(
    "确认同步到 NAS",
    `${busyWarn}${initNote}${emptyNote}
    <p class="prose">${e(dirLabels[preview.direction] || preview.direction)}</p>
    <p class="backup-path">NAS 目标：${e(preview.nas_root)}</p>
    <div class="verify-grid">
      <div><strong>${preview.experiments_to_nas_count}</strong><small>推送到 NAS（实验）</small></div>
      <div><strong>${preview.files_to_nas} 个 · ${size(preview.bytes_to_nas)}</strong><small>待上传文件</small></div>
      <div><strong>${preview.experiments_to_local_count}</strong><small>拉取到本机（实验）</small></div>
      <div><strong>${preview.files_to_local} 个 · ${size(preview.bytes_to_local)}</strong><small>待下载文件</small></div>
    </div>
    ${preview.workspaces_to_create_nas?.length ? `<p class="field-hint">将在 NAS 新建工作空间：<strong>${preview.workspaces_to_create_nas.map((w) => e(w.name)).join("、")}</strong></p>` : ""}
    ${preview.workspaces_to_create_local?.length ? `<p class="field-hint">将在本机新建工作空间：<strong>${preview.workspaces_to_create_local.map((w) => e(w.name)).join("、")}</strong></p>` : ""}
    ${expRows.length ? `<h3 class="section-title">待同步实验清单（显示前 ${expRows.length} 项）</h3><ul class="result-list">${expRows.slice(0, 20).map((item) => `<li><strong>${e(item.dir)}</strong> [${e(item.workspace)}] ${e(item.id)} · ${e(item.title)}（${item.action === "create" ? "新增实验" : "更新内容"}，${item.files} 个文件 · ${size(item.bytes)}）</li>`).join("")}</ul>` : ""}
    <p class="field-hint">相同文件（${preview.files_skipped} 个）自动跳过；不会删除目标端已有实验。</p>`,
    async () => {
      closeDialog(true);
      $("task-panel").hidden = false;
      const result = await runAction("nas.sync", payload);
      if (result.cancelled) return;
      showNASSyncResult(result);
      await renderPage();
    },
    { wide: true, label: "立即开始同步", kicker: "本机 ⇄ NAS 同步" },
  );
}
function showNASSyncResult(result) {
  $("task-panel").hidden = true;
  openDialog(
    "NAS 同步已完成",
    `<div class="alert success">本机与 NAS 实验库同步已完成，索引与校验摘要已刷新。</div>
    <p class="backup-path">${e(result.nas_root)}</p>
    <div class="verify-grid">
      <div><strong>${result.experiments_pushed || 0}</strong><small>推送实验数</small></div>
      <div><strong>${result.files_copied_nas || 0} 个 · ${size(result.bytes_copied_nas || 0)}</strong><small>写入 NAS</small></div>
      <div><strong>${result.experiments_pulled || 0}</strong><small>拉取实验数</small></div>
      <div><strong>${result.files_copied_local || 0} 个 · ${size(result.bytes_copied_local || 0)}</strong><small>写入本机</small></div>
    </div>
    ${result.workspaces_created_nas ? `<p class="field-hint">在 NAS 新建了 ${result.workspaces_created_nas} 个工作空间。</p>` : ""}
    ${result.workspaces_created_local ? `<p class="field-hint">在本机新建了 ${result.workspaces_created_local} 个工作空间。</p>` : ""}
    ${result.conflicts_saved ? `<p class="field-hint">发现 ${result.conflicts_saved} 个双向修改冲突文件，旧版本已保留为 .nas-conflict-* 副本。</p>` : ""}
    <p class="field-hint">跳过未变更文件 ${result.files_skipped || 0} 个。其他电脑现可通过「NAS 实验库」直接查看最新资料。</p>`,
    null,
    { wide: true, kicker: "本机 ⇄ NAS 同步" },
  );
}
function openNASConnector() {
  openDialog(
    "连接 NAS 实验库",
    `<p class="field-hint">程序运行在本机，实验文件保存在 NAS。这里不保存 NAS 账号或密码；连接和权限由系统管理。</p><div class="form-grid">${field("nas_root", "NAS 挂载目录", "", { required: true, wide: true, hint: "Mac 例如 /Volumes/课题共享/实验库；Windows 粘贴网络驱动器或共享文件夹的完整路径。" })}${field("nas_name", "本机连接名称", "", { wide: true, hint: "例如 材料实验 NAS，留空沿用实验库名称。" })}<div class="form-field wide"><label for="nas-mode">连接方式</label><select id="nas-mode" name="nas_mode"><option value="viewer">只读查看（其他电脑）</option><option value="writer">编辑主机（同一时间一台）</option></select></div><label class="checkbox-label wide"><input type="checkbox" name="nas_initialize">首次建立或将已关闭的原库设为 NAS 实验库</label><p class="field-hint wide">首次建立请选择编辑主机，并确认原程序已关闭；现有实验文件会保留。普通只读连接不会初始化或修改共享目录。</p></div>`,
    async (form) => {
      await enterNAS({
        root: String(form.get("nas_root")).trim(),
        name: String(form.get("nas_name")).trim(),
        mode: form.get("nas_mode"),
        initialize: form.has("nas_initialize"),
      });
    },
    { wide: true, label: "连接并打开", kicker: "NAS" },
  );
  state.dialog.freezeOnSubmit = true;
}
async function enterNAS(values) {
  if (state.nasConnecting) throw new Error("正在连接 NAS，请稍候");
  if (state.uploadXHR)
    throw new Error("请先完成或停止当前文件发送，再切换实验库");
  const dialog = state.dialog;
  state.nasConnecting = true;
  try {
    const result = await api("nas/open", {
      method: "POST",
      body: JSON.stringify(values),
    });
    if (state.dialog !== dialog) {
      toast("NAS 已连接，可从 NAS 实验库重新打开");
      return;
    }
    closeDialog(true);
    const target = new URL(result.url);
    target.searchParams.set("theme", $("theme-select").value);
    location.assign(target.href);
  } finally {
    state.nasConnecting = false;
  }
}

async function openMCPDialog() {
  const data = await api("mcp/config");
  const jsonConfig = JSON.stringify(data.stdio_config, null, 2);
  const rows = (data.tools || [])
    .map(
      (t) =>
        `<tr><td class="mono">${e(t.name)}</td><td><span class="badge ${t.read_only ? "done" : "running"}">${t.read_only ? "只读" : "读写"}</span></td><td>${e(t.description)}</td></tr>`,
    )
    .join("");
  openDialog(
    "AI / MCP 标准接口",
    `<div class="alert">${icon("info")}expvault 内置标准 Model Context Protocol（JSON-RPC 2.0）接口，支持直接接入 Antigravity、Claude Desktop、Cursor、VS Code 或 Gemini CLI。所有写入通过 <code>harness.lock</code> 串行保护，并遵守 NAS 只读限制。</div>
    <div class="form-divider">方式一：标准 Stdio MCP 客户端配置（推荐）</div>
    <p class="field-hint">将下方配置复制到你的 AI 工具 MCP 配置文件中，即可直接读写当前实验库（<code>${e(data.root)}</code>）：</p>
    <textarea id="mcp-config-text" class="sync-pairing-code" rows="10" readonly aria-label="MCP 客户端配置 JSON">${e(jsonConfig)}</textarea>
    <div class="toolbar-group mcp-copy-bar"><button type="button" class="button small primary" id="mcp-copy-config">${icon("copy")}复制 MCP 配置 JSON</button><span class="field-hint">HTTP 接口：<code>POST ${e(data.http_endpoint)}</code>（需本机与当前会话认证）</span></div>
    <div class="form-divider">已开放的 MCP 工具（共 ${(data.tools || []).length} 项）</div>
    <div class="table-wrap mcp-tools-wrap"><table><thead><tr><th>工具名称</th><th>权限</th><th>功能说明</th></tr></thead><tbody>${rows}</tbody></table></div>`,
    null,
    { wide: true, kicker: `MCP ${data.server?.version || ""}` },
  );
  $("mcp-copy-config")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(jsonConfig);
      toast("已复制 MCP 配置 JSON 到剪贴板");
    } catch {
      $("mcp-config-text")?.select();
      toast("请按 Ctrl+C 复制已选中的配置");
    }
  });
}
