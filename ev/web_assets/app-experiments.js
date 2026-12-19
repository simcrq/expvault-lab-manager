"use strict";

const parameterPins = new Map();
function parameterPreferenceKey(expId) {
  return (
    "expvault.web.parameters:" +
    JSON.stringify([state.session?.root || "", expId])
  );
}
function pinnedParameters(expId) {
  const key = parameterPreferenceKey(expId);
  if (parameterPins.has(key)) return parameterPins.get(key);
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value)
      ? value.filter((key) => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}
function orderedParameters(record) {
  const pins = pinnedParameters(record.id);
  return Object.entries(record.params || {}).sort(
    ([a], [b]) => Number(pins.includes(b)) - Number(pins.includes(a)),
  );
}
function parameterValue(value) {
  return value === "" || value == null
    ? "未填写"
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
}
function conditionSummaryHTML(record) {
  const conds = record.process_conditions || [];
  if (!conds.length) return "";
  const best = conds.find((c) => c.status === "best");
  const imgCount = conds.reduce((sum, c) => sum + (c.images?.length || 0), 0);
  return `<div class="exp-cond-summary"><span class="exp-cond-pill">${icon("grid")}${conds.length} 组工艺条件${imgCount ? ` · ${imgCount} 图` : ""}</span>${best ? `<span class="exp-cond-best" title="${e(best.name)}">★ 最优：${scientificHTML(best.name)}</span>` : ""}</div>`;
}
function compactParameters(record, limit = 2) {
  const condHtml = conditionSummaryHTML(record);
  const values = orderedParameters(record);
  if (!values.length && condHtml) return condHtml;
  return (
    condHtml +
    (values.length
      ? `<dl class="compact-parameters">${values
          .slice(0, limit)
          .map(
            ([key, value]) =>
              `<div><dt>${scientificHTML(key)}</dt><dd>${scientificHTML(parameterValue(value))}</dd></div>`,
          )
          .join(
            "",
          )}</dl>${values.length > limit ? `<span class="parameter-more">另 ${values.length - limit} 项参数</span>` : ""}`
      : '<span class="muted">未填写参数</span>')
  );
}
const collapsedDetailPanels = new Map();
function detailPanelPreferenceKey(expId, panel) {
  return (
    "expvault.web.collapsed-panel:" +
    JSON.stringify([state.session?.root || "", expId, panel])
  );
}
function detailPanelCollapsed(expId, panel) {
  const key = detailPanelPreferenceKey(expId, panel);
  if (!collapsedDetailPanels.has(key)) {
    let collapsed = false;
    try {
      collapsed = localStorage.getItem(key) === "true";
    } catch {}
    collapsedDetailPanels.set(key, collapsed);
  }
  return collapsedDetailPanels.get(key);
}
function detailPanelToggle(panel, label, collapsed, count = "") {
  return `<button type="button" class="text-button panel-collapse-toggle ${collapsed ? "panel-restore-toggle" : ""}" data-action="toggle-detail-panel" data-panel="${panel}" aria-expanded="${!collapsed}" aria-controls="experiment-${panel}-panel" aria-label="${collapsed ? "展开" : "折叠"}${label}"><span class="panel-collapse-chevron" aria-hidden="true">${icon("arrow")}</span>${collapsed ? "展开" + e(label) : "折叠"}${collapsed && count ? `<span class="section-count">${e(count)}</span>` : ""}</button>`;
}
function parameterPanel(meta) {
  const values = orderedParameters(meta),
    pins = pinnedParameters(meta.id);
  if (state.parameterExpId !== meta.id) {
    state.parameterExpId = meta.id;
    state.parametersExpanded = false;
  }
  const shown = state.parametersExpanded ? values : values.slice(0, 6);
  const collapsed = detailPanelCollapsed(meta.id, "parameters");
  return `${collapsed ? detailPanelToggle("parameters", "关键实验参数", true, `${values.length} 项`) : ""}<section id="experiment-parameters-panel" class="panel parameters-panel" ${collapsed ? "hidden" : ""} aria-label="关键实验参数"><header class="panel-header"><div><h2>关键实验参数 <span class="section-count">${values.length}</span></h2><p>点击图钉置顶常看参数，切换页签也能查看。</p></div><div class="toolbar-group">${collapsed ? "" : detailPanelToggle("parameters", "关键实验参数", false)}${values.length > 6 ? `<button type="button" class="text-button" data-action="toggle-parameters" aria-expanded="${!!state.parametersExpanded}">${state.parametersExpanded ? "收起参数" : `查看全部 ${values.length} 项`}</button>` : ""}<button type="button" class="text-button" data-action="edit-parameters">编辑参数</button></div></header><div id="experiment-parameters-content">${shown.length ? `<dl class="parameter-grid">${shown.map(([key, value]) => `<div class="parameter-card ${pins.includes(key) ? "pinned" : ""}"><dt>${scientificHTML(key)}<button type="button" class="icon-button parameter-pin" data-action="pin-parameter" data-param="${e(key)}" aria-pressed="${pins.includes(key)}" aria-label="${pins.includes(key) ? "取消置顶参数" : "置顶参数"} ${e(key)}">${icon("pin")}</button></dt><dd class="${parameterValue(value).length > 16 ? "long-value" : ""}">${scientificHTML(parameterValue(value))}</dd></div>`).join("")}</dl>` : '<div class="parameter-empty">还没有设置工艺或测试参数。<button class="text-button" data-action="edit-parameters">添加参数</button></div>'}</div></section>`;
}
function measurementPanel(meta) {
  const groups = meta.measurement_groups || [];
  const collapsed = detailPanelCollapsed(meta.id, "measurements");
  return `${collapsed ? detailPanelToggle("measurements", "仪器与对照测量", true, `${groups.length} 台仪器`) : ""}<section id="experiment-measurements-panel" class="panel measurements-panel" ${collapsed ? "hidden" : ""} aria-label="仪器与对照测量"><header class="panel-header"><div><h2>仪器与对照测量 <span class="section-count">${groups.length} 台仪器</span></h2><p class="field-hint">同一仪器可多次记录同名参数，按测量组横向对照。</p></div><div class="toolbar-group">${collapsed ? "" : detailPanelToggle("measurements", "仪器与对照测量", false)}${button("add-instrument", "添加仪器", "plus")}</div></header><div id="experiment-measurements-content">${
    groups.length
      ? groups
          .map((group) => {
            const runs = group.runs || [];
            const keys = [
              ...new Set(runs.flatMap((run) => Object.keys(run.params || {}))),
            ];
            const hasFiles = runs.some((run) => (run.files || []).length > 0);
            const paramRows = keys
              .map(
                (key) =>
                  `<tr><th scope="row">${scientificHTML(key)}</th>${runs.map((run) => `<td>${Object.hasOwn(run.params || {}, key) ? scientificHTML(parameterValue(run.params[key])) : '<span class="muted">—</span>'}</td>`).join("")}</tr>`,
              )
              .join("");
            const fileRow = hasFiles
              ? `<tr class="measurement-files-row"><th scope="row">结果文件</th>${runs
                  .map((run) => {
                    const flist = run.files || [];
                    if (!flist.length) return '<td><span class="muted">—</span></td>';
                    return `<td><div class="measurement-files-cell">${flist
                      .map((f) => {
                        const isImg = kind(f.path) === "图片";
                        return `<span class="measurement-file-chip"><button type="button" class="text-button measurement-file-btn" data-action="preview-file" data-path="${e(f.path)}" title="${e(f.path)}">${isImg ? icon("image") : icon("file")}<span>${e(f.name || f.path.split("/").pop())}</span></button><a class="measurement-file-dl" href="${e(fileURL(f.path, true))}" download title="下载 ${e(f.name || f.path)}">${icon("download")}</a></span>`;
                      })
                      .join("")}</div></td>`;
                  })
                  .join("")}</tr>`
              : "";
            return `<article class="measurement-group" data-instrument-id="${e(group.id)}"><header class="measurement-heading"><div><h3>${scientificHTML(group.name)}</h3><p>仪器型号：<strong>${scientificHTML(group.model || "未记录")}</strong> · ${runs.length} 组测量</p></div><div class="toolbar-group">${button("edit-instrument", "编辑仪器", "edit", `data-group="${e(group.id)}"`)}${button("add-measurement", "记录测量", "plus", `data-group="${e(group.id)}"`, true)}<button type="button" class="button small danger" data-action="delete-instrument" data-group="${e(group.id)}" ${nasReadOnly() ? 'disabled title="NAS 只读查看，请在编辑主机修改"' : ""}>${icon("trash")}删除仪器</button></div></header>${runs.length ? `<div class="comparison-scroll"><table class="measurement-table"><caption class="sr-only">${e(group.name)}的对照测量</caption><thead><tr><th scope="col">参数 / 结果</th>${runs.map((run) => `<th scope="col" data-run-id="${e(run.id)}"><strong>${scientificHTML(run.name)}</strong><small>${e(date(run.measured_at, true))} · ${e(run.operator || "未署名")}</small><div class="toolbar-group"><button type="button" class="text-button" data-action="edit-measurement" data-group="${e(group.id)}" data-run="${e(run.id)}" aria-label="编辑测量 ${e(run.name)}">编辑</button><button type="button" class="text-button" data-action="copy-measurement" data-group="${e(group.id)}" data-run="${e(run.id)}" aria-label="复制测量 ${e(run.name)}">复制为新测量</button><button type="button" class="text-button danger-text" data-action="delete-measurement" data-group="${e(group.id)}" data-run="${e(run.id)}" aria-label="删除测量 ${e(run.name)}">删除</button></div></th>`).join("")}</tr></thead><tbody>${paramRows}${fileRow}</tbody></table></div><p class="field-hint comparison-hint">每列为一次测量，支持参数与结果文件对照；缺少项显示为 —。</p>` : '<p class="prose muted measurement-empty">已记录仪器型号，点击「记录测量」添加第一组参数或结果文件。</p>'}</article>`;
          })
          .join("")
      : '<p class="prose muted measurement-empty">还没有仪器记录。添加仪器后，可记录初测、复测和不同条件下的参数。</p>'
  }</div></section>`;
}
function experimentGroupChips(names) {
  return (names || [])
    .map(
      (name) =>
        `<button type="button" class="group-chip" data-action="filter-experiment-group" data-group-name="${e(name)}">${scientificHTML(name)}</button>`,
    )
    .join("");
}
function experimentRows(records, selectable = false) {
  const canManage = selectable && !nasReadOnly();
  return records
    .map(
      (r) =>
        `<tr>${selectable ? `<td class="col-select"><input type="checkbox" data-experiment-check data-id="${e(r.id)}" aria-label="选择实验 ${e(r.title)}" ${state.experimentSelection.has(r.id) ? "checked" : ""}></td>` : ""}<td class="col-experiment"><button class="text-button experiment-title" data-action="open-experiment" data-id="${e(r.id)}">${scientificHTML(r.title)}</button><span class="cell-subtitle">样品 ${scientificHTML(r.device || "未填写")} · ${e(date(r.date))}</span>${r.groups?.length ? `<div class="experiment-group-line">${experimentGroupChips(r.groups)}</div>` : ""}</td><td class="col-status">${badge(r.status)}${statusButton(r)}</td><td class="col-parameters">${compactParameters(r)}</td><td class="col-updated">${e(date(r.updated_at, true))}</td><td class="col-files">${r.file_count || 0} 个<span class="cell-subtitle">${size(r.total_bytes)}</span></td><td class="col-open"><div class="table-actions"><button class="icon-button" data-action="open-experiment" data-id="${e(r.id)}" aria-label="打开 ${e(r.title)}" title="打开实验">${icon("arrow")}</button>${canManage ? `<button class="icon-button" data-action="toggle-archive-row" data-id="${e(r.id)}" data-archived="${r.archived ? "1" : "0"}" aria-label="${r.archived ? "取消归档" : "归档"} ${e(r.title)}" title="${r.archived ? "取消归档（恢复为已完成）" : "归档此实验"}">${icon("archive")}</button><button class="icon-button" data-action="transfer-experiment" data-id="${e(r.id)}" aria-label="转移 ${e(r.title)} 到其他工作空间" title="转移到其他工作空间">${icon("folder")}</button><button class="icon-button danger" data-action="delete-experiment" data-id="${e(r.id)}" aria-label="删除 ${e(r.title)}" title="永久删除此实验">${icon("trash")}</button>` : ""}</div></td></tr>`,
    )
    .join("");
}
function experimentTable(records, selectable = false) {
  return `<div class="table-wrap"><table class="experiment-table"><caption class="sr-only">实验项目与关键参数</caption><thead><tr>${selectable ? '<th scope="col" class="col-select"><input type="checkbox" id="select-all-experiments" aria-label="选择本页实验"></th>' : ""}<th scope="col" class="col-experiment">实验 / 样品</th><th scope="col" class="col-status">状态</th><th scope="col" class="col-parameters">关键参数</th><th scope="col" class="col-updated">最近更新</th><th scope="col" class="col-files">实验资料</th><th scope="col" class="col-open"><span class="sr-only">打开实验</span></th></tr></thead><tbody>${experimentRows(records, selectable)}</tbody></table></div>`;
}
const sourceLabels = {
  web: "网页",
  mcp: "MCP",
  direct_file: "直写文件",
  phone: "手机扫码",
  gui: "桌面端",
  cli: "命令行",
};
function actorCategory(item) {
  const t = item?.actor_type || "";
  const s = item?.source || "";
  if (t === "ai" || s === "mcp") return "ai";
  if (t === "external" || s === "direct_file") return "external";
  if (t === "human" || s) return "human";
  return "unknown";
}
function actorBadgeHTML(item) {
  const cat = actorCategory(item);
  const src = item?.source || "";
  const actor = (item?.actor || "").trim();
  if (cat === "ai") {
    const label = actor && actor !== "AI" && actor !== "AI (MCP)" ? `AI · MCP (${actor.replace(/^AI\s*\((.*)\)$/, "$1")})` : "AI · MCP";
    return `<span class="actor-badge actor-ai" title="由 AI 通过 MCP 接口操作">${e(label)}</span>`;
  }
  if (cat === "external") {
    return `<span class="actor-badge actor-external" title="直接写入或修改磁盘文件（外部程序或 AI 直写）">直写文件 · 外部/AI</span>`;
  }
  if (cat === "human") {
    const srcName = sourceLabels[src] || src || "网页";
    const extra = actor && actor !== "人工" && actor !== srcName ? ` · ${actor}` : "";
    return `<span class="actor-badge actor-human" title="由人工通过${e(srcName)}操作">人工 · ${e(srcName)}${e(extra)}</span>`;
  }
  return `<span class="actor-badge actor-unknown">历史记录</span>`;
}
function activities(items) {
  return `<div class="activity-list">${
    items
      .slice(0, 5)
      .map(
        (item) =>
          `<div class="activity-item"><span class="activity-symbol">${icon(item.action === "create" ? "plus" : item.action === "backup" ? "shield" : "note")}</span><div class="activity-detail"><div class="activity-title-row"><strong>${e(eventNames[item.action] || item.action)}</strong>${item.actor_type || item.source ? actorBadgeHTML(item) : ""}</div><p>${e(item.detail || item.exp_id || "实验库记录")}</p><time>${e(date(item.ts, true))}</time></div></div>`,
      )
      .join("") || '<p class="muted">还没有活动记录</p>'
  }</div>`;
}
async function renderPage({ focusHeading = false } = {}) {
  const generation = ++state.generation;
  const content = $("content");
  const keepContent = !focusHeading && $("page-title");
  $("global-query").value = state.listQuery;
  content.setAttribute("aria-busy", "true");
  if (!keepContent)
    content.innerHTML =
      '<div class="loading"><progress aria-label="读取实验资料"></progress><span>正在读取实验资料…</span></div>';
  const active = state.view === "experiment" ? "experiments" : state.view;
  document
    .querySelectorAll(".nav-item")
    .forEach((el) => {
      const current = el.dataset.nav === active;
      el.classList.toggle("active", current);
      if (current) el.setAttribute("aria-current", "page");
      else el.removeAttribute("aria-current");
    });
  $("breadcrumb-current").textContent = {
    overview: "工作概览",
    experiments: "实验项目",
    experiment: "实验详情",
    files: "文件资料",
    backups: "备份与校验",
    sync: "自动同步",
  }[state.view];
  try {
    let html;
    if (state.view === "overview") html = await overviewPage();
    else if (state.view === "experiments") html = await experimentsPage();
    else if (state.view === "backups") html = await backupsPage();
    else if (state.view === "sync") html = await syncPage();
    else if (state.view === "files") html = await libraryPage();
    else html = await detailPage();
    if (generation !== state.generation) return;
    const scrollTop = window.scrollY;
    content.innerHTML = nasBanner() + html;
    hydratePage();
    applyNASReadOnly();
    const heading = content.querySelector("h1");
    if (heading) {
      heading.id = "page-title";
      heading.tabIndex = -1;
    }
    document.title = `${heading?.textContent || $("breadcrumb-current").textContent} · expvault`;
    if (focusHeading && !$("editor").open)
      heading?.focus({ preventScroll: true });
    else {
      if (scrollTop) window.scrollTo({ top: scrollTop, behavior: "instant" });
      $("page-status").textContent = `已更新${$("breadcrumb-current").textContent}`;
    }
  } catch (error) {
    if (generation !== state.generation) return;
    if (keepContent) toast(errorText(error), true);
    else content.innerHTML = `<div class="error-panel" role="alert"><h2>暂时无法读取资料</h2><p>${e(errorText(error))}</p>${button("reload", "重新读取", "refresh")}</div>`;
  } finally {
    if (generation === state.generation) content.setAttribute("aria-busy", "false");
  }
}
async function overviewPage() {
  const [data, active] = await Promise.all([
    api("overview"),
    api(
      "experiments?" +
        query({ status: "running", limit: 12, offset: state.activePage * 12 }),
    ),
  ]);
  if (state.activePage && !active.items.length) {
    state.activePage = Math.max(0, Math.ceil(active.total / 12) - 1);
    return overviewPage();
  }
  $("nav-count").textContent = data.experiments;
  const cards = [
    ["实验总数", data.experiments, "当前实验库的全部记录", "flask", "all"],
    ["进行中", data.running, "打开实验，继续记录", "activity", "running"],
    ["已完成", data.done, "实验结果与过程可追溯", "check", "done"],
    [
      "实验资料",
      data.files,
      `${size(data.bytes)} · 原始文件保存在本地`,
      "folder",
      "files",
    ],
  ];
  return (
    '<section class="overview-welcome">' +
    pageHeading(
      "LAB WORKSPACE",
      "实验工作台",
      "查看样品、关键条件和最新记录，继续你的实验。",
      button("new-experiment", "新建实验", "plus", "", true),
    ) +
    `<div class="overview-context"><span>${icon("folder")}${scientificHTML(state.session.workspace?.name || state.session.project)}</span><span>${icon("shield")}原始文件保留 · 校验可追溯</span></div></section>` +
    `<div class="stats-grid">${cards.map(([label, value, foot, name, filter]) => `<button type="button" class="stat-card" data-action="overview-filter" data-filter="${filter}" aria-label="查看${label}"><span class="stat-icon">${icon(name)}</span><span class="stat-label">${label}</span><span class="stat-value">${e(value)}</span><span class="stat-foot">${e(foot)}${icon("arrow")}</span></button>`).join("")}</div>
    <section class="active-section" aria-label="进行中的实验"><header class="section-heading"><div><h2>进行中的实验 <span class="section-count">${active.total}</span></h2><p>样品与关键参数速览，可直接修改状态。</p></div><button class="text-button" data-action="show-running">查看全部 ${icon("arrow")}</button></header>
    ${active.items.length ? `<div class="active-grid">${active.items.map((record) => `<article class="active-experiment" data-exp-id="${e(record.id)}"><div class="active-card-meta"><span title="${e(record.device)}">${icon("flask")}样品 ${scientificHTML(record.device || "未填写")}</span><span class="running-indicator" aria-hidden="true"></span></div><h3><button class="text-button" data-action="open-experiment" data-id="${e(record.id)}" title="${e(record.title)}">${scientificHTML(record.title)}</button></h3><div class="active-card-parameters">${compactParameters(record, 2)}</div><footer><span>${e(record.operator || "未填写操作人")} · ${e(date(record.date))}</span>${statusButton(record)}</footer></article>`).join("")}</div><footer class="active-pagination"><span>共 ${active.total} 个 · 第 ${state.activePage + 1} / ${Math.ceil(active.total / 12)} 页 · 每页 12 个</span>${active.total > 12 ? `<div class="toolbar-group"><button class="button small" data-action="active-previous" ${state.activePage === 0 ? "disabled" : ""}>上一页</button><button class="button small" data-action="active-next" ${!active.has_more ? "disabled" : ""}>下一页</button></div>` : ""}</footer>` : `<div class="panel">${empty("当前没有进行中的实验", "可以从实验项目继续已有记录，或新建一项实验。", button("new-experiment", "新建实验", "plus"))}</div>`}</section>
    <div class="dashboard-grid"><section class="panel"><header class="panel-header"><h2>最近的实验</h2><a class="text-button" href="/?view=experiments" data-nav="experiments">查看全部 ${icon("arrow")}</a></header>${data.recent.length ? experimentTable(data.recent) : empty("还没有实验记录", "新建实验后，即可填写参数、记录过程并整理资料。")}</section><section class="panel"><header class="panel-header"><h2>最近记录</h2>${icon("clock")}</header>${activities(data.events)}</section></div>`
  );
}
async function experimentsPage() {
  const groups = await api("groups");
  const groupQuery =
    state.groupFilter === "ungrouped"
      ? { ungrouped: "1" }
      : state.groupFilter.startsWith("group:")
        ? { group: state.groupFilter.slice(6) }
        : {};
  const data = await api(
    "experiments?" +
      query({
        q: state.listQuery,
        status: state.status,
        archived: state.archived ? "1" : undefined,
        offset: state.page * 30,
        limit: 30,
        ...groupQuery,
      }),
  );
  return (
    pageHeading(
      "EXPERIMENTS",
      "实验项目",
      "管理实验目标、样品参数、过程记录和全部资料。",
      button("manage-experiment-groups", "管理分组", "folder") +
        button("new-experiment", "新建实验", "plus", "", true),
    ) +
    `<div class="toolbar"><div class="toolbar-group"><div class="search-box">${icon("search")}<input id="experiment-query" aria-label="筛选实验" value="${e(state.listQuery)}" placeholder="搜索实验、样品或文件标签"></div><select id="status-filter" aria-label="实验状态"><option value="">全部状态</option>${Object.entries(
      statuses,
    )
      .map(
        ([key, value]) =>
          `<option value="${key}" ${state.status === key ? "selected" : ""}>${value}</option>`,
      )
      .join(
        "",
      )}</select><select id="experiment-group-filter" aria-label="实验分组筛选"><option value="">全部分组</option><option value="ungrouped" ${state.groupFilter === "ungrouped" ? "selected" : ""}>未分组</option>${groups.items.map((item) => `<option value="group:${e(item.name)}" ${state.groupFilter === "group:" + item.name ? "selected" : ""}>${e(item.name)}（${item.count}）</option>`).join("")}${groupQuery.group && !groups.items.some((item) => item.name === groupQuery.group) ? `<option value="${e(state.groupFilter)}" selected>${e(groupQuery.group)}（暂无实验）</option>` : ""}</select></div><label class="checkbox-label"><input id="include-archived" type="checkbox" ${state.archived ? "checked" : ""}>包含已归档</label></div><section class="panel"><div class="experiment-selection-bar"><span id="experiment-selection-count">已选 ${state.experimentSelection.size} 个</span><div class="toolbar-group">${button("bulk-add-groups", "添加到分组", "plus", `data-experiment-bulk ${state.experimentSelection.size ? "" : "disabled"}`)}${button("bulk-remove-groups", "移出分组", "folder", `data-experiment-bulk ${state.experimentSelection.size ? "" : "disabled"}`)}${button("bulk-archive", "批量归档", "archive", `data-experiment-bulk ${state.experimentSelection.size ? "" : "disabled"}`)}${state.archived ? button("bulk-unarchive", "批量取消归档", "refresh", `data-experiment-bulk ${state.experimentSelection.size ? "" : "disabled"}`) : ""}${button("bulk-transfer", "转移工作空间", "folder", `data-experiment-bulk ${state.experimentSelection.size ? "" : "disabled"}`)}${button("clear-experiment-selection", "清空选择", "close", `data-experiment-bulk ${state.experimentSelection.size ? "" : "disabled"}`)}</div></div><p class="experiment-selection-hint field-hint">可跨页选择，最多 200 个；支持批量编组、批量归档与跨工作空间转移。更改筛选会清空选择。</p>${data.items.length ? experimentTable(data.items, true) : empty("没有找到匹配的实验", "试试其他关键词，或新建一项实验。")}<footer class="table-footer"><span>共 ${data.total} 个匹配实验 · 第 ${state.page + 1} 页</span><div class="toolbar-group"><button class="button small" data-action="previous-page" ${state.page === 0 ? "disabled" : ""}>上一页</button><button class="button small" data-action="next-page" ${!data.has_more ? "disabled" : ""}>下一页</button></div></footer></section>`
  );
}

async function detailPage() {
  if (!state.expId)
    return empty(
      "先选择一项实验",
      "在实验项目中选择要查看的记录。",
      `<a class="button primary" href="/?view=experiments" data-nav="experiments">查看实验项目</a>`,
    );
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  state.meta = meta;
  const condCount = (meta.process_conditions || []).length;
  const actions =
    `<details class="experiment-reuse"><summary class="button">${icon("copy")}复用 / 管理</summary><div class="reuse-menu">${button("duplicate-experiment", "复制实验", "copy")}${button("batch-experiments", "按模板批量生成", "plus")}${button("transfer-experiment", "转移到其他工作空间", "folder", `data-id="${e(meta.id)}"`)}${button("archive", meta.archived ? "取消归档（恢复）" : "归档实验", "archive")}<button type="button" class="button danger" data-action="delete-experiment" data-id="${e(meta.id)}" ${nasReadOnly() ? 'disabled title="NAS 只读查看，请在编辑主机修改"' : ""}>${icon("trash")}永久删除实验</button></div></details>` +
    button("archive", meta.archived ? "取消归档" : "归档", "archive") +
    button("edit-experiment", "编辑实验", "edit") +
    button("phone-import", "扫码传入", "upload") +
    button("import", "导入资料", "upload", "", true);
  const inlineStatus = meta.archived
    ? `${badge("archived")}`
    : `<select id="quick-exp-status" class="quick-status-select status-${e(meta.status)}" aria-label="快速修改实验状态" ${nasReadOnly() ? "disabled" : ""}>${Object.entries(
        statuses,
      )
        .filter(([key]) => key !== "archived")
        .map(
          ([key, label]) =>
            `<option value="${key}" ${meta.status === key ? "selected" : ""}>${label}</option>`,
        )
        .join("")}</select>`;
  let html = `<div class="page-heading detail-heading compact-detail-heading"><div><a class="back-link" href="/?view=experiments" data-nav="experiments">${icon("back")}返回实验项目</a><div class="detail-identity"><h1>${scientificHTML(meta.title)}</h1>${inlineStatus}</div><div class="detail-meta-bar"><span class="mono">${e(meta.id)}</span><span>${e(date(meta.date))}</span><span>样品 <strong>${scientificHTML(meta.device || "未填")}</strong></span>${meta.batch ? `<span>批次 <strong>${scientificHTML(meta.batch)}</strong></span>` : ""}<span>${e(meta.operator || "未署名")}</span>${meta.project ? `<span>${e(meta.project)}</span>` : ""}${meta.groups?.length ? `<span class="detail-inline-groups">${experimentGroupChips(meta.groups)}</span>` : ""}<button type="button" class="text-button" data-action="edit-experiment-groups">设置分组</button></div>${meta.template_source ? `<p class="field-hint">来源模板：${scientificHTML(meta.template_source.title || "")} · ${e(meta.template_source.id || "")}</p>` : ""}</div><div class="heading-actions">${actions}</div></div><div class="tabs" role="tablist" aria-label="实验内容">${[
    ["conditions", `工艺条件 · ${condCount}`],
    ["summary", "实验概览与参数"],
    ["steps", `步骤与日志 · ${(meta.steps || []).length}`],
    ["files", `文件资料 · ${meta.file_count || 0}`],
    ["history", "变更记录"],
  ]
    .map(
      ([key, label]) =>
        `<button id="detail-tab-${key}" class="tab ${state.tab === key ? "active" : ""}" role="tab" aria-selected="${state.tab === key}" aria-controls="detail-panel" tabindex="${state.tab === key ? 0 : -1}" data-action="detail-tab" data-tab="${key}">${e(label)}</button>`,
    )
    .join("")}</div>`;
  const tabPanel = (body) =>
    html +
    `<div id="detail-panel" role="tabpanel" aria-labelledby="detail-tab-${state.tab}" tabindex="0">${body}</div>`;
  if (state.tab === "conditions") return tabPanel(conditionsSection(meta));
  if (state.tab === "files") return tabPanel(await filesSection());
  if (state.tab === "steps") return tabPanel(stepsSection(meta));
  if (state.tab === "history") {
    const allHistory = [...(meta.history || [])].reverse();
    const hCounts = {
      all: allHistory.length,
      human: allHistory.filter((i) => actorCategory(i) === "human").length,
      ai: allHistory.filter((i) => actorCategory(i) === "ai").length,
      external: allHistory.filter((i) => actorCategory(i) === "external").length,
    };
    const shownHistory = state.historyActorFilter
      ? allHistory.filter((i) => actorCategory(i) === state.historyActorFilter)
      : allHistory;
    const hFilters = [
      ["", "全部", hCounts.all],
      ["human", "人工（网页 / 桌面）", hCounts.human],
      ["ai", "AI（MCP 接口）", hCounts.ai],
      ["external", "直写文件（外部/AI）", hCounts.external],
    ]
      .map(
        ([k, label, cnt]) =>
          `<button type="button" class="cond-filter-pill ${state.historyActorFilter === k ? "active" : ""}" data-action="history-filter-actor" data-actor="${k}">${label} <span>${cnt}</span></button>`,
      )
      .join("");
    return tabPanel(
      `<section class="panel"><header class="panel-header"><div><h2>实验变更记录</h2><p class="field-hint history-hint">清晰追溯每条记录是由人工网页操作、AI 通过 MCP 接口写入，还是直接写入磁盘文件。</p></div><span class="muted">最近 100 条</span></header><div class="history-filter-bar"><div class="cond-filter-pills" role="group" aria-label="按操作方筛选变更记录">${hFilters}</div></div><div class="table-wrap"><table><thead><tr><th>时间</th><th>操作方 / 来源</th><th>操作</th><th>内容</th></tr></thead><tbody>${
        shownHistory
          .map(
            (item) =>
              `<tr><td class="col-updated">${e(date(item.ts, true))}</td><td class="col-actor">${actorBadgeHTML(item)}</td><td>${e(eventNames[item.action] || item.action)}</td><td class="file-name">${e(item.detail)}</td></tr>`,
          )
          .join("") || '<tr><td colspan="4">没有匹配的变更记录</td></tr>'
      }</tbody></table></div></section>`,
    );
  }
  const ro = nasReadOnly();
  const inlineBlock = (key, label, value, placeholder, renderFn = scientificHTML) =>
    `<div class="inline-editable-box${ro ? " readonly" : ""}" ${ro ? "" : `data-action="inline-edit-field" data-field-key="${key}" data-field-label="${e(label)}" title="点击方框直接编辑${e(label)}"`}><p class="prose ${value ? "" : "empty"}${key === "notes" ? " experiment-notes" : ""}">${value ? renderFn(value) : e(placeholder)}</p></div>`;
  const prose = (title, key, name) =>
    `<section class="panel"><div class="panel-body spaced"><div class="inline-section-head"><h3 class="section-title">${icon(name)}${title}</h3>${ro ? "" : `<button type="button" class="text-button inline-edit-hint" data-action="inline-edit-field" data-field-key="${key}" data-field-label="${e(title)}">${icon("edit")}编辑</button>`}</div>${inlineBlock(key, title, meta[key], "暂未填写，点击此处直接输入。")}</div></section>`;
  const latest = (meta.steps || []).at(-1);
  const latestNote = (meta.journal_blocks || [])
    .filter((entry) => entry.kind === "entry")
    .at(-1);
  return tabPanel(
    `<div id="experiment-parameters">${parameterPanel(meta)}</div><div id="experiment-measurements">${measurementPanel(meta)}</div><div class="detail-grid"><div class="section-stack">
    <section class="panel findings-panel"><header class="panel-header"><h2>实验结果与下一步</h2><button type="button" class="text-button" data-action="quick-edit-findings">${icon("edit")}弹窗批量编辑</button></header><div class="findings-grid"><div><div class="inline-section-head"><h3>结果与观察</h3></div>${inlineBlock("results", "结果与观察", meta.results, "尚未记录结果，点击此处直接输入。")}</div><div><div class="inline-section-head"><h3>结论与下一步</h3></div>${inlineBlock("conclusion", "结论与下一步", meta.conclusion, "尚未填写结论与后续计划，点击此处直接输入。")}</div></div></section>
    <div class="context-grid">${prose("实验目的", "purpose", "target")}${prose("测试条件", "conditions", "flask")}</div>
    <section class="panel"><div class="panel-body spaced"><div class="inline-section-head"><h3 class="section-title">${icon("tag")}实验标签与备注</h3>${ro ? "" : `<button type="button" class="text-button inline-edit-hint" data-action="inline-edit-field" data-field-key="notes" data-field-label="实验备注">${icon("edit")}编辑备注</button>`}</div><div class="tag-line">${tagHTML(meta.tags) || '<span class="muted">暂无标签</span>'}</div>${inlineBlock("notes", "实验备注", meta.notes, "暂无备注，点击此处直接输入（支持 **加粗** 与上下标）。", notesHTML)}</div></section>
  </div><aside class="detail-sidebar"><section class="panel"><header class="panel-header"><h2>现场记录</h2><span class="section-count">${(meta.steps || []).length} 步</span></header><div class="panel-body"><p class="latest-step-label">最近的实验步骤</p>${latest ? `<strong class="latest-step-title">${scientificHTML(latest.title || `步骤 ${latest.number}`)}</strong><p class="prose latest-step-text">${scientificHTML(latest.text || "暂无文字记录")}</p><p class="field-hint">${e(date(latest.created_at, true))}</p>` : '<p class="prose empty">还没有步骤，先记录本次操作与条件。</p>'}${latest ? referencesHTML(latest.references) : ""}${latestNote ? `<div class="latest-note"><p class="latest-step-label">最近的日志</p><p class="prose latest-step-text">${scientificHTML(latestNote.text)}</p>${referencesHTML(latestNote.references)}</div>` : ""}<div class="record-actions">${button("add-step", "记录步骤", "plus", "", true)}${button("add-note", "追加日志", "note")}</div></div></section>
  <section class="panel"><div class="panel-body spaced"><h3 class="section-title">${icon("shield")}资料与归档</h3><p class="prose">文件 ${meta.file_count || 0} 个 · ${size(meta.total_bytes)}</p><dl class="metadata-list"><dt>创建时间</dt><dd>${e(date(meta.created_at, true))}</dd><dt>最近更新</dt><dd>${e(date(meta.updated_at, true))}</dd><dt>实验类别</dt><dd>${e(meta.category || "未填写")}</dd></dl><div class="heading-actions">${button("verify", "校验文件", "shield")}${button("transfer-experiment", "转移空间", "folder", `data-id="${e(meta.id)}"`)}${button("archive", meta.archived ? "取消归档" : "归档实验", "archive")}<button type="button" class="button danger" data-action="delete-experiment" data-id="${e(meta.id)}" ${nasReadOnly() ? 'disabled title="NAS 只读查看，请在编辑主机修改"' : ""}>${icon("trash")}删除实验</button></div></div></section></aside></div>`,
  );
}

function stepsSection(meta) {
  const stepsHTML = (meta.steps || [])
    .map(
      (step) =>
        `<article class="step-card"><header class="step-header"><span class="step-number">${String(step.number).padStart(2, "0")}</span><div class="step-title"><h3>${scientificHTML(step.title)}</h3><small>${e(step.author || "未署名")} · ${e(date(step.created_at, true))}</small></div><button class="icon-button" data-action="edit-step" data-number="${step.number}" aria-label="编辑步骤 ${step.number}">${icon("edit")}</button></header><p class="prose">${scientificHTML(step.text)}</p>${referencesHTML(step.references)}${step.images?.length ? `<div class="step-images${step.images.length === 1 ? " single-image" : ""}">${step.images.map((image) => `<button type="button" data-action="preview-file" data-path="${e(image.path)}" title="点击放大查看 ${e(image.name)}"><img src="${e(fileURL(image.path))}" alt="${e(image.name)}" loading="lazy"><span title="${e(image.name)}">${e(image.name)}</span></button>`).join("")}</div>` : ""}</article>`,
    )
    .join("");
  return `<div class="toolbar"><span class="muted">按步骤记录操作、观察与过程图片。</span><div class="toolbar-group">${button("add-note", "追加日志", "note")}${button("add-step", "记录步骤", "plus", "", true)}</div></div><div class="detail-grid"><div class="timeline">${stepsHTML || `<div class="panel">${empty("把实验过程记录下来", "每个步骤都可以包含文字、时间与多张过程图片。", button("add-step", "记录第一步", "plus", "", true))}</div>`}</div><aside class="panel"><header class="panel-header"><h2>实验日志</h2>${icon("note")}</header><div class="panel-body"><div class="journal">${journalHTML(meta)}</div>${meta.journal_truncated ? '<p class="field-hint">此处展示前 256 KB，完整日志可从文件资料下载。</p>' : ""}</div></aside></div>`;
}
async function libraryPage() {
  const records = await api("experiments?limit=200&archived=1");
  if (!records.items.length)
    return (
      pageHeading(
        "FILES & MATERIALS",
        "文件资料",
        "按实验组织图片、视频、数据与文件标签。",
      ) +
      `<section class="panel">${empty("先创建一项实验", "资料将保存在对应实验下，并登记哈希与文件标签。", button("new-experiment", "新建实验", "plus", "", true))}</section>`
    );
  if (!state.expId || !records.items.some((r) => r.id === state.expId))
    state.expId = records.items[0].id;
  state.meta = await api("experiment?" + query({ exp_id: state.expId }));
  return (
    pageHeading(
      "FILES & MATERIALS",
      "文件资料",
      "照片、视频与仪器数据，保留原格式，也能按文件标签快速找到。",
      button("import", "导入资料", "upload", "", true),
    ) +
    `<div class="choice-card">${icon("flask")}<label for="library-experiment">当前实验</label><select id="library-experiment">${records.items.map((r) => `<option value="${e(r.id)}" ${r.id === state.expId ? "selected" : ""}>${e(r.id + " · " + r.title)}</option>`).join("")}</select><button class="text-button" data-action="open-experiment" data-id="${e(state.expId)}">查看实验 ${icon("arrow")}</button></div>${records.has_more ? '<p class="field-hint">此处列出前 200 个实验；其他实验可在实验项目中搜索后进入文件资料。</p>' : ""}<div class="files-section">${await filesSection()}</div>`
  );
}
async function filesSection() {
  const data = await api(
    "files?" +
      query({
        exp_id: state.expId,
        q: state.fileQuery,
        role: state.fileRole,
        offset: state.filePage * 200,
        limit: 200,
      }),
  );
  state.files = data.items;
  state.selected.clear();
  const isGrid = state.fileViewMode === "grid";
  const gridBody = `<div class="file-card-grid">${data.items
    .map((f) => {
      const isImg = kind(f.relpath) === "图片" && !f.missing;
      const baseName = f.relpath.split("/").pop() || f.relpath;
      return `<article class="file-grid-card">
        <div class="file-grid-top">
          <input type="checkbox" data-file-check="${e(f.relpath)}" aria-label="选择 ${e(f.relpath)}" ${f.missing ? "disabled" : ""}>
          <span class="file-grid-kind">${e(kind(f.relpath))} · ${f.missing ? "已丢失" : size(f.size)}</span>
          <a class="cond-icon-btn" href="${e(fileURL(f.relpath, true))}" download aria-label="下载 ${e(baseName)}" title="下载">${icon("download")}</a>
        </div>
        <button type="button" class="file-grid-preview" data-action="preview-file" data-path="${e(f.relpath)}" title="${e(f.relpath)}">
          ${isImg ? `<img src="${e(fileURL(f.relpath))}" alt="${e(baseName)}" loading="lazy" />` : `<div class="file-grid-placeholder">${kindIcon(f.relpath)}<span>${e(kind(f.relpath))}</span></div>`}
        </button>
        <div class="file-grid-info">
          <button type="button" class="text-button file-grid-name" data-action="preview-file" data-path="${e(f.relpath)}" title="${e(f.relpath)}">${e(baseName)}</button>
          <small class="file-grid-path" title="${e(f.relpath)}">${e(f.relpath)}</small>
          ${f.tags?.length ? `<div class="tag-line">${tagHTML(f.tags)}</div>` : ""}
        </div>
      </article>`;
    })
    .join("")}</div>`;
  const tableBody = `<div class="table-wrap"><table><thead><tr><th class="table-checkbox"><input id="select-all-files" type="checkbox" aria-label="选择本页所有可用文件"></th><th>文件名称 / 路径</th><th>类型 / 大小</th><th>文件标签</th><th>操作</th></tr></thead><tbody>${data.items.map((f) => `<tr><td class="table-checkbox"><input type="checkbox" data-file-check="${e(f.relpath)}" aria-label="选择 ${e(f.relpath)}" ${f.missing ? "disabled" : ""}></td><td><div class="file-title-wrap"><span class="type-icon">${kindIcon(f.relpath)}</span><button class="text-button file-name" data-action="preview-file" data-path="${e(f.relpath)}">${e(f.relpath)}</button></div></td><td>${e(kind(f.relpath))}<span class="cell-subtitle">${f.missing ? "文件已丢失" : size(f.size)}</span></td><td><div class="tag-line">${tagHTML(f.tags) || '<span class="muted">—</span>'}</div></td><td><div class="table-actions"><button class="icon-button" data-action="preview-file" data-path="${e(f.relpath)}" aria-label="预览 ${e(f.relpath)}">${icon("search")}</button><a class="icon-button" href="${e(fileURL(f.relpath, true))}" download aria-label="下载 ${e(f.relpath)}">${icon("download")}</a></div></td></tr>`).join("")}</tbody></table></div>`;
  return `${nasReadOnly() ? "" : `<div id="files-quick-drop" class="quick-file-drop">${icon("upload")}<span>将图片、视频或数据文件直接拖到此处，一键归档并校验 SHA256</span><button type="button" class="button small" data-action="quick-files-upload">选择文件直传</button></div>`}
  <div class="toolbar"><div class="toolbar-group"><div class="search-box">${icon("search")}<input id="file-query" aria-label="筛选文件名或标签" value="${e(state.fileQuery)}" placeholder="按文件名或文件标签查找"></div><select id="file-role" aria-label="文件角色"><option value="">全部资料</option>${state.session.roles.map((r) => `<option value="${e(r.role)}" ${state.fileRole === r.role ? "selected" : ""}>${e(r.label)}</option>`).join("")}</select></div><div class="toolbar-group"><div class="cond-layout-switch" role="group" aria-label="文件显示方式"><button type="button" class="cond-layout-btn ${isGrid ? "active" : ""}" data-action="file-view-mode" data-mode="grid">${icon("grid")}<span>缩略图</span></button><button type="button" class="cond-layout-btn ${!isGrid ? "active" : ""}" data-action="file-view-mode" data-mode="list">${icon("list")}<span>列表</span></button></div>${button("scan", "扫描目录", "refresh")}${state.view === "experiment" ? button("import", "导入窗口", "upload") : ""}</div></div><div class="toolbar"><span id="selected-count" class="files-toolbar-count">共 ${data.total} 个文件</span><div class="toolbar-group">${isGrid && data.items.length ? '<label class="checkbox-label"><input id="select-all-files" type="checkbox">全选本页</label>' : ""}<button class="button small" id="file-download-button" data-action="download-files" disabled>${icon("download")}打包下载</button><button class="button small" id="file-tag-button" data-action="edit-file-tags" disabled>${icon("tag")}批量标签</button><button class="button small danger" id="file-delete-button" data-action="delete-files" disabled>${icon("trash")}删除所选</button></div></div><section class="panel">${data.items.length ? (isGrid ? gridBody : tableBody) : empty("还没有匹配的资料", "可以直接拖拽文件到上方快速上传，或扫描实验目录。", button("import", "导入资料", "upload", "", true))}<footer class="table-footer"><span>共 ${data.total} 个文件 · 每页 200 项</span><div class="toolbar-group"><button class="button small" data-action="files-previous" ${state.filePage === 0 ? "disabled" : ""}>上一页</button><button class="button small" data-action="files-next" ${!data.has_more ? "disabled" : ""}>下一页</button></div></footer></section>`;
}

async function openDeleteExperiment(expId) {
  const preview = await api("delete-experiment-preview?" + query({ exp_id: expId }));
  const refWarning = preview.external_references?.length
    ? `<div class="alert warning">注意：以下其他实验引用了本实验的文件，删除后这些引用将变为缺失状态：<ul class="result-list">${preview.external_references.slice(0, 10).map((r) => `<li>${e(r.exp_id)} · ${e(r.title)}（${e(r.path)}）</li>`).join("")}</ul></div>`
    : "";
  openDialog(
    "警告：永久删除实验",
    `<div class="alert danger-alert">
      <strong>此操作将从磁盘永久删除该实验目录及其全部数据，无法撤销！</strong>
      <p>如果只是想暂时隐藏历史实验，建议改用「归档实验」；如需删除，建议先在「备份与校验」中创建一次全库备份。</p>
    </div>
    <dl class="metadata-list delete-exp-summary">
      <dt>实验编号</dt><dd class="mono">${e(preview.exp_id)}</dd>
      <dt>实验标题</dt><dd><strong>${scientificHTML(preview.title)}</strong></dd>
      <dt>所在工作空间</dt><dd>${scientificHTML(state.session.workspace?.name || state.session.project)}</dd>
      <dt>目录路径</dt><dd class="mono">${e(preview.folder)}</dd>
      <dt>将被删除的内容</dt><dd>${preview.file_count} 个文件（${size(preview.total_bytes)}）· ${preview.condition_count} 组工艺条件 · ${preview.step_count} 个步骤</dd>
    </dl>
    ${refWarning}
    ${field("confirmation", "输入大写 DELETE 确认永久删除", "", { required: true, hint: "确认后将立即删除该实验目录与索引记录。" })}`,
    async (form) => {
      if (form.get("confirmation") !== "DELETE")
        throw new Error("请输入大写 DELETE 确认删除");
      await runAction("experiments.delete", {
        exp_id: preview.exp_id,
        expected_revision: preview.revision,
        confirmation: "DELETE",
      });
      closeDialog(true);
      state.experimentSelection.delete(preview.exp_id);
      state.experimentLabels.delete(preview.exp_id);
      toast(`已永久删除实验 ${preview.exp_id} · ${preview.title}`);
      if (state.view === "experiment" && state.expId === preview.exp_id) {
        state.expId = "";
        await navigate("experiments", "");
      } else {
        await renderPage();
      }
    },
    { wide: true, label: "永久删除实验", kicker: preview.exp_id },
  );
  $("dialog-submit").classList.add("danger");
}


let searchTimer;
function clearExperimentSelection() {
  state.experimentSelection.clear();
  state.experimentLabels.clear();
  document
    .querySelectorAll("[data-experiment-check]")
    .forEach((input) => (input.checked = false));
  updateExperimentSelection();
}
function updateExperimentSelection() {
  const inputs = [...document.querySelectorAll("[data-experiment-check]")];
  for (const input of inputs)
    if (input.checked)
      state.experimentLabels.set(
        input.dataset.id,
        input.closest("tr").querySelector(".experiment-title").textContent,
      );
  const selected = inputs.filter((input) => input.checked).length;
  const all = $("select-all-experiments");
  if (all) {
    all.checked = inputs.length > 0 && selected === inputs.length;
    all.indeterminate = selected > 0 && selected < inputs.length;
  }
  const count = $("experiment-selection-count");
  if (count) count.textContent = `已选 ${state.experimentSelection.size} 个`;
  document
    .querySelectorAll("[data-experiment-bulk]")
    .forEach(
      (button) =>
        (button.disabled = nasReadOnly() || !state.experimentSelection.size),
    );
}
function experimentGroupsField(names = []) {
  return field("groups", "实验分组", (names || []).join(", "), {
    wide: true,
    hint: "逗号分隔，可加入多个组；填写新名称即可建组，留空表示未分组。",
  });
}
async function openExperimentGroups() {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  openDialog(
    "设置实验分组",
    `<p class="prose">${scientificHTML(meta.title)}</p>${experimentGroupsField(meta.groups)}<p class="field-hint">分组仅在当前工作空间内组织实验，不移动或复制文件。</p>`,
    async (form) => {
      const dialog = state.dialog;
      await runAction("experiments.update", {
        exp_id: meta.id,
        expected_revision: meta.revision,
        changes: { groups: tags(form.get("groups")) },
      });
      if (state.dialog === dialog) {
        closeDialog(true);
        await renderPage();
      }
      toast("实验分组已保存");
    },
    { wide: true, label: "保存分组", kicker: meta.id },
  );
  state.dialog.freezeOnSubmit = true;
}
async function openBulkGroups(mode) {
  const ids = [...state.experimentSelection];
  if (!ids.length) throw new Error("请先勾选要编组的实验");
  openDialog(
    mode === "add" ? "添加到实验分组" : "移出实验分组",
    `<p class="prose">已选 ${ids.length} 个实验。</p><ul class="group-selection-preview">${ids
      .slice(0, 5)
      .map((id) => `<li>${e(state.experimentLabels.get(id) || id)}</li>`)
      .join(
        "",
      )}${ids.length > 5 ? `<li>以及其他 ${ids.length - 5} 个实验</li>` : ""}</ul>${experimentGroupsField()}<p class="field-hint">${mode === "add" ? "可填写已有或新分组名称；原有其他分组保留。" : "只移除填写的分组关系；实验、资料与其他分组保留。"}</p>`,
    async (form) => {
      const dialog = state.dialog;
      const names = tags(form.get("groups"));
      if (!names.length) throw new Error("请填写至少一个分组");
      const result = await runAction("experiments.groups", {
        exp_ids: ids,
        groups: names,
        mode,
      });
      state.experimentSelection.clear();
      state.experimentLabels.clear();
      if (state.dialog === dialog) {
        closeDialog(true);
        await renderPage();
      }
      toast(`已更新 ${result.updated} 个实验的分组`);
    },
    {
      wide: true,
      label: mode === "add" ? "确认添加" : "确认移出",
      kicker: "当前工作空间",
    },
  );
  state.dialog.freezeOnSubmit = true;
}
async function openGroupManager() {
  const data = await api("groups");
  openDialog(
    "管理实验分组",
    `<p class="field-hint">一个实验可加入多个分组，计数包含已归档实验。移出最后一个成员后，该分组不再列出。</p>${data.items.length ? `<div class="table-wrap group-manager-table"><table><thead><tr><th>分组</th><th>实验数量</th><th>操作</th></tr></thead><tbody>${data.items.map((item) => `<tr><td><button type="button" class="text-button" data-action="filter-experiment-group" data-group-name="${e(item.name)}">${scientificHTML(item.name)}</button></td><td>${item.count} 个<small class="cell-subtitle">进行中 ${item.running} 个</small></td><td><div class="toolbar-group">${button("rename-experiment-group", "重命名", "edit", `data-group-name="${e(item.name)}"`)}${button("dissolve-experiment-group", "解散分组", "close", `data-group-name="${e(item.name)}"`)}</div></td></tr>`).join("")}</tbody></table></div>` : '<p class="prose">还没有分组。先勾选实验后「添加到分组」，或从实验详情「设置分组」。</p>'}`,
    null,
    { wide: true, kicker: "当前工作空间" },
  );
}
async function renameExperimentGroup(name) {
  openDialog(
    "重命名实验分组",
    `<p class="prose">当前名称：${scientificHTML(name)}</p>${field("new_group_name", "新分组名称", name, { required: true, wide: true, hint: "名称最多 80 字。若新名称已存在，将合并到该组；实验和文件保留。" })}`,
    async (form) => {
      const dialog = state.dialog;
      const result = await runAction("groups.rename", {
        name,
        new_name: String(form.get("new_group_name")).trim(),
      });
      if (state.groupFilter === "group:" + name)
        state.groupFilter = "group:" + result.name;
      state.experimentSelection.clear();
      state.experimentLabels.clear();
      if (state.dialog === dialog) {
        closeDialog(true);
        await renderPage();
        await openGroupManager();
      }
      toast("分组名称已更新");
    },
    { wide: true, label: "保存名称" },
  );
  state.dialog.freezeOnSubmit = true;
}
function hydratePage() {
  document.querySelector('[role="tablist"]')?.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = [...event.currentTarget.querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const next = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tabs.forEach((tab, position) => (tab.tabIndex = position === next ? 0 : -1));
    tabs[next].focus();
  });
  const bindSearch = (id, update) => {
    const field = $(id);
    if (field)
      field.addEventListener("input", () => {
        if (id === "experiment-query") clearExperimentSelection();
        const value = field.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          update(value);
          renderPage().then(() => {
            const fresh = $(id);
            if (fresh) {
              fresh.focus();
              fresh.setSelectionRange(value.length, value.length);
            }
          });
        }, 350);
      });
  };
  bindSearch("experiment-query", (value) => {
    state.listQuery = value;
    state.page = 0;
  });
  bindSearch("file-query", (value) => {
    state.fileQuery = value;
    state.filePage = 0;
  });
  $("status-filter")?.addEventListener("change", (event) => {
    clearExperimentSelection();
    state.status = event.target.value;
    state.page = 0;
    renderPage();
  });
  $("include-archived")?.addEventListener("change", (event) => {
    clearExperimentSelection();
    state.archived = event.target.checked;
    state.page = 0;
    renderPage();
  });
  $("experiment-group-filter")?.addEventListener("change", (event) => {
    clearExperimentSelection();
    state.groupFilter = event.target.value;
    state.page = 0;
    renderPage();
  });
  document.querySelectorAll("[data-experiment-check]").forEach((input) =>
    input.addEventListener("change", () => {
      if (input.checked) {
        if (state.experimentSelection.size >= 200) {
          input.checked = false;
          toast("每次最多选择 200 个实验，请分批编组", true);
          return;
        }
        state.experimentSelection.add(input.dataset.id);
      } else {
        state.experimentSelection.delete(input.dataset.id);
        state.experimentLabels.delete(input.dataset.id);
      }
      updateExperimentSelection();
    }),
  );
  $("select-all-experiments")?.addEventListener("change", (event) => {
    const inputs = [...document.querySelectorAll("[data-experiment-check]")];
    const next = new Set(state.experimentSelection);
    inputs.forEach((input) =>
      event.target.checked
        ? next.add(input.dataset.id)
        : next.delete(input.dataset.id),
    );
    if (next.size > 200) {
      toast("每次最多选择 200 个实验，请分批编组", true);
      updateExperimentSelection();
      return;
    }
    state.experimentSelection = next;
    inputs.forEach((input) => (input.checked = event.target.checked));
    updateExperimentSelection();
  });
  updateExperimentSelection();
  $("file-role")?.addEventListener("change", (event) => {
    state.fileRole = event.target.value;
    state.filePage = 0;
    renderPage();
  });
  $("library-experiment")?.addEventListener("change", (event) =>
    navigate("files", event.target.value),
  );
  document.querySelectorAll("[data-file-check]").forEach((input) =>
    input.addEventListener("change", () => {
      input.checked
        ? state.selected.add(input.dataset.fileCheck)
        : state.selected.delete(input.dataset.fileCheck);
      updateSelection();
    }),
  );
  $("select-all-files")?.addEventListener("change", (event) => {
    document
      .querySelectorAll("[data-file-check]:not(:disabled)")
      .forEach((input) => {
        input.checked = event.target.checked;
        input.checked
          ? state.selected.add(input.dataset.fileCheck)
          : state.selected.delete(input.dataset.fileCheck);
      });
    updateSelection();
  });
  document.querySelectorAll(".step-images img, .cond-hero-img, .cond-thumb img, .file-grid-preview img").forEach((image) =>
    image.addEventListener("error", () => {
      image.hidden = true;
    }),
  );
  $("quick-exp-status")?.addEventListener("change", async (event) => {
    const select = event.target;
    const nextStatus = select.value;
    if (!state.meta || nextStatus === state.meta.status) return;
    select.disabled = true;
    try {
      const updated = await runAction("experiments.update", {
        exp_id: state.meta.id,
        expected_revision: state.meta.revision,
        changes: { status: nextStatus },
      });
      state.meta = updated;
      select.className = `quick-status-select status-${updated.status}`;
      toast(`状态已切换为「${statuses[updated.status] || updated.status}」`);
    } catch (error) {
      select.value = state.meta.status;
      toast(errorText(error), true);
    } finally {
      select.disabled = nasReadOnly();
    }
  });
  const condQueryInput = $("cond-query");
  if (condQueryInput) {
    let condSearchTimer = null;
    condQueryInput.addEventListener("input", () => {
      const val = condQueryInput.value;
      clearTimeout(condSearchTimer);
      condSearchTimer = setTimeout(() => {
        state.condQuery = val;
        refreshConditionsView();
        const fresh = $("cond-query");
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(val.length, val.length);
        }
      }, 180);
    });
  }
  $("cond-sort")?.addEventListener("change", (event) => {
    state.condSort = event.target.value;
    refreshConditionsView();
  });
  document.querySelectorAll("[data-cond-compare]").forEach((input) =>
    input.addEventListener("change", () => {
      const cid = input.dataset.condCompare;
      if (input.checked) {
        if (state.condCompare.size >= 4) {
          input.checked = false;
          toast("每次最多选择 4 组工艺条件并排对比", true);
          return;
        }
        state.condCompare.add(cid);
      } else {
        state.condCompare.delete(cid);
      }
      refreshConditionsView();
    }),
  );
  document.querySelectorAll("[data-cond-status]").forEach((select) =>
    select.addEventListener("change", async () => {
      const cid = select.dataset.condStatus;
      const nextStatus = select.value;
      select.disabled = true;
      try {
        const updated = await runAction("conditions.status", {
          exp_id: state.expId,
          expected_revision: state.meta.revision,
          cond_id: cid,
          status: nextStatus,
        });
        state.meta = updated;
        refreshConditionsView();
        toast(`已标记为「${conditionStatusInfo[nextStatus]?.label || nextStatus}」`);
      } catch (error) {
        toast(errorText(error), true);
        await renderPage();
      }
    }),
  );
  document.querySelectorAll(".condition-card").forEach((card) => {
    card.addEventListener("click", (event) => {
      if (event.target.closest("button, input, select, a, label")) return;
      state.condPasteTarget = card.dataset.condId;
      document
        .querySelectorAll(".condition-card.paste-active")
        .forEach((el) => el.classList.remove("paste-active"));
      card.classList.add("paste-active");
    });
    card.addEventListener("focus", () => {
      state.condPasteTarget = card.dataset.condId;
      document
        .querySelectorAll(".condition-card.paste-active")
        .forEach((el) => el.classList.remove("paste-active"));
      card.classList.add("paste-active");
    });
  });
  if (!nasReadOnly()) {
    document.querySelectorAll("[data-cond-drop]").forEach((zone) => {
      let dragDepth = 0;
      zone.addEventListener("dragenter", (event) => {
        if (!event.dataTransfer?.types?.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepth++;
        zone.classList.add("drag-over");
      });
      zone.addEventListener("dragover", (event) => {
        if (!event.dataTransfer?.types?.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
      });
      zone.addEventListener("dragleave", (event) => {
        if (!event.dataTransfer?.types?.includes("Files")) return;
        event.stopPropagation();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) zone.classList.remove("drag-over");
      });
      zone.addEventListener("drop", async (event) => {
        if (!event.dataTransfer?.files?.length) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepth = 0;
        zone.classList.remove("drag-over");
        const cid = zone.dataset.condDrop;
        await quickUploadToCondition(cid, event.dataTransfer.files);
      });
    });
    const quickDrop = $("files-quick-drop");
    if (quickDrop) {
      quickDrop.addEventListener("dragover", (event) => {
        if (!event.dataTransfer?.types?.includes("Files")) return;
        event.preventDefault();
        quickDrop.classList.add("drag-over");
      });
      quickDrop.addEventListener("dragleave", () =>
        quickDrop.classList.remove("drag-over"),
      );
      quickDrop.addEventListener("drop", async (event) => {
        event.preventDefault();
        quickDrop.classList.remove("drag-over");
        if (event.dataTransfer?.files?.length)
          await quickImportFiles(event.dataTransfer.files);
      });
    }
  }
}

async function openQuickFindingsEditor() {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  state.meta = meta;
  openDialog(
    "快速记录结果与结论",
    `<div class="form-grid">${field("results", "结果与观察", meta.results, { type: "textarea", wide: true })}${field("conclusion", "结论与下一步", meta.conclusion, { type: "textarea", wide: true })}${field("notes", "实验备注", meta.notes, { type: "textarea", wide: true })}</div>`,
    async (form) => {
      const values = Object.fromEntries(form);
      await runAction("experiments.update", {
        exp_id: meta.id,
        expected_revision: meta.revision,
        changes: values,
      });
      closeDialog(true);
      toast("结果与结论已保存");
      await renderPage();
    },
    { wide: true, label: "保存记录", kicker: meta.id },
  );
}

function startInlineFieldEdit(trigger, key, label) {
  if (nasReadOnly() || !state.meta) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && trigger.classList.contains("inline-editable-box")) {
    return;
  }
  const box = trigger.classList.contains("inline-editable-box")
    ? trigger
    : trigger.closest("section, .findings-grid > div")?.querySelector(`.inline-editable-box[data-field-key="${key}"]`);
  if (!box || box.dataset.editing === "1") return;
  const originalHTML = box.innerHTML;
  const originalValue = String(state.meta[key] || "");
  box.dataset.editing = "1";
  box.classList.add("editing");
  box.innerHTML = `<div class="inline-edit-editor">
    <textarea class="inline-edit-textarea" data-scientific aria-label="编辑${e(label)}" placeholder="请输入${e(label)}…">${e(originalValue)}</textarea>
    <div class="inline-edit-footer">
      <span class="field-hint">Ctrl+Enter 保存 · Esc 取消</span>
      <div class="toolbar-group">
        <button type="button" class="button small" data-inline-cancel>取消</button>
        <button type="button" class="button small primary" data-inline-save>保存</button>
      </div>
    </div>
  </div>`;
  setupScientificInputs();
  const textarea = box.querySelector(".inline-edit-textarea");
  const saveBtn = box.querySelector("[data-inline-save]");
  const cancelBtn = box.querySelector("[data-inline-cancel]");
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);

  const restore = () => {
    delete box.dataset.editing;
    box.classList.remove("editing");
    box.innerHTML = originalHTML;
  };
  const save = async () => {
    const nextValue = textarea.value;
    if (nextValue === originalValue) {
      restore();
      return;
    }
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    saveBtn.textContent = "保存中…";
    try {
      const fresh = await api("experiment?" + query({ exp_id: state.expId }));
      await runAction("experiments.update", {
        exp_id: fresh.id,
        expected_revision: fresh.revision,
        changes: { [key]: nextValue },
      });
      toast(`${label}已保存`);
      await renderPage();
    } catch (error) {
      saveBtn.disabled = false;
      cancelBtn.disabled = false;
      saveBtn.textContent = "保存";
      toast(errorText(error), true);
    }
  };

  const editorEl = box.querySelector(".inline-edit-editor");
  editorEl.addEventListener("click", (ev) => ev.stopPropagation());
  cancelBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    restore();
  });
  saveBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    save();
  });
  textarea.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      save();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      restore();
    }
  });
}

async function toggleRowArchive(expId) {
  const meta = await api("experiment?" + query({ exp_id: expId }));
  const verb = meta.archived ? "取消归档（恢复为已完成状态）" : "归档此实验（保留全部数据与文件）";
  if (!confirm(`确定${verb}？\n${meta.id} · ${meta.title}`)) return;
  await runAction("experiments.archive", {
    exp_id: meta.id,
    archived: !meta.archived,
    expected_revision: meta.revision,
  });
  toast(meta.archived ? `已取消归档 ${meta.id}` : `已归档 ${meta.id}`);
  await renderPage();
}

async function openBulkArchive(archived) {
  const ids = [...state.experimentSelection];
  if (!ids.length) throw new Error("请先勾选要操作的实验");
  const verb = archived ? "批量归档" : "批量取消归档";
  openDialog(
    `${verb} ${ids.length} 个实验`,
    `<div class="alert">${icon("archive")}${archived ? "归档后实验会从默认列表隐藏（勾选「包含已归档」可随时查看和恢复），全部原始文件、工艺条件和日志均完整保留。" : "取消归档后，已归档的实验将恢复为「已完成」状态并重新显示在默认列表中。"}</div>
    <ul class="group-selection-preview">${ids
      .slice(0, 8)
      .map((id) => `<li>${e(state.experimentLabels.get(id) || id)}</li>`)
      .join("")}${ids.length > 8 ? `<li>还有 ${ids.length - 8} 个实验…</li>` : ""}</ul>`,
    async () => {
      closeDialog(true);
      $("task-panel").hidden = false;
      const result = await runAction("experiments.bulk_archive", {
        exp_ids: ids,
        archived,
      });
      $("task-panel").hidden = true;
      clearExperimentSelection();
      toast(
        `${verb}完成：更新 ${result.updated} 个${result.skipped ? `，跳过 ${result.skipped} 个` : ""}`,
      );
      await renderPage();
    },
    { label: `确认${verb}`, kicker: "批量管理" },
  );
}

async function openTransferExperiments(expIds) {
  const ids = (expIds || []).filter(Boolean);
  if (!ids.length) throw new Error("请先选择要转移的实验");
  const preview = await api(
    "transfer-preview?" + query({ exp_ids: JSON.stringify(ids) }),
  );
  const availableTargets = (preview.workspaces || []).filter((w) => w.available);
  if (!availableTargets.length) {
    openDialog(
      "转移实验到其他工作空间",
      `<div class="alert">${icon("folder")}当前实验库还没有其他可用的工作空间。请先点击左侧「工作空间」新建目标工作空间，再回来转移实验。</div>`,
      null,
      { kicker: "跨工作空间转移" },
    );
    return;
  }

  const totalFiles = preview.items.reduce((acc, i) => acc + (i.file_count || 0), 0);
  const totalBytes = preview.items.reduce((acc, i) => acc + (i.total_bytes || 0), 0);
  const refWarnings = [];
  if (preview.incoming_references?.length) {
    refWarnings.push(
      `本工作空间内有其他实验引用了待转移实验的文件（${preview.incoming_references.length} 处）：${preview.incoming_references
        .slice(0, 5)
        .map((r) => `${r.exp_id} 引用 ${r.target_exp_id}/${r.path}`)
        .join("；")}`,
    );
  }
  if (preview.outgoing_references?.length) {
    refWarnings.push(
      `待转移实验的步骤/日志引用了原工作空间其他实验的文件（${preview.outgoing_references.length} 处），转移后跨空间引用会显示为缺失。`,
    );
  }

  openDialog(
    ids.length === 1 ? "转移实验到其他工作空间" : `批量转移 ${ids.length} 个实验到其他工作空间`,
    `<p class="prose">从当前工作空间「<strong>${scientificHTML(preview.current_workspace.name)}</strong>」安全转移实验目录、原始文件、工艺条件、步骤日志与分组到目标工作空间。</p>
    <div class="form-grid">
      <div class="form-field wide">
        <label for="transfer-target-ws">选择目标工作空间</label>
        <select id="transfer-target-ws" name="target_workspace_id" data-picker-filter>
          ${availableTargets.map((w) => `<option value="${e(w.id)}">${e(w.name)}${w.project && w.project !== w.name ? " · " + e(w.project) : ""}</option>`).join("")}
        </select>
      </div>
    </div>
    <div id="transfer-rename-note"></div>
    ${refWarnings.length ? `<div class="alert warning">${refWarnings.map((w) => `<p>${e(w)}</p>`).join("")}</div>` : ""}
    <div class="verify-grid">
      <div><strong>${preview.items.length}</strong><small>待转移实验</small></div>
      <div><strong>${totalFiles}</strong><small>实验文件数</small></div>
      <div><strong>${size(totalBytes)}</strong><small>预计搬运数据量</small></div>
    </div>
    <ul class="result-list">${preview.items.slice(0, 12).map((item) => `<li><span class="mono">${e(item.exp_id)}</span> · ${e(item.title)}（${item.file_count} 文件 · ${item.condition_count} 组工艺条件）</li>`).join("")}${preview.items.length > 12 ? `<li>还有 ${preview.items.length - 12} 个实验…</li>` : ""}</ul>
    <p class="field-hint">转移会先将完整目录复制到目标工作空间并建立索引，确认无误后再清理原工作空间目录；若目标空间存在相同实验编号，会自动重新编号并保留记录。</p>`,
    async (form) => {
      const targetId = String(form.get("target_workspace_id") || "").trim();
      if (!targetId) throw new Error("请选择目标工作空间");
      closeDialog(true);
      $("task-panel").hidden = false;
      const result = await runAction("experiments.transfer", {
        exp_ids: ids,
        target_workspace_id: targetId,
      });
      $("task-panel").hidden = true;
      for (const id of ids) {
        state.experimentSelection.delete(id);
        state.experimentLabels.delete(id);
      }
      showTransferResult(result);
      if (state.view === "experiment" && ids.includes(state.expId)) {
        state.expId = "";
        await navigate("experiments", "");
      } else {
        await renderPage();
      }
    },
    { wide: true, label: "确认转移实验", kicker: "跨工作空间转移" },
  );

  const dialog = state.dialog;
  const controller = new AbortController();
  dialog.cleanup = () => controller.abort();
  const checkRenames = async () => {
    const targetId = $("transfer-target-ws")?.value;
    if (!targetId) return;
    try {
      const check = await api(
        "transfer-preview?" + query({ exp_ids: JSON.stringify(ids), target_workspace_id: targetId }),
        { signal: controller.signal },
      );
      if (state.dialog !== dialog) return;
      const colliding = (check.items || []).filter((i) => i.will_rename);
      $("transfer-rename-note").innerHTML = colliding.length
        ? `<div class="alert warning">目标工作空间已存在相同编号（${colliding.map((i) => e(i.exp_id)).join("、")}），转移时将自动分配新编号并在变更记录中注明原编号。</div>`
        : "";
    } catch {}
  };
  $("transfer-target-ws").addEventListener("change", checkRenames, { signal: controller.signal });
  await checkRenames();
}

function showTransferResult(result) {
  $("task-panel").hidden = true;
  const items = result.transferred || [];
  const target = result.target_workspace || {};
  openDialog(
    "实验已转移至目标工作空间",
    `<div class="alert success">已将 ${items.length} 个实验从「${e(result.source_workspace?.name || "原工作空间")}」安全转移至「<strong>${e(target.name || "目标工作空间")}</strong>」。</div>
    <ul class="result-list">${items.map((item) => `<li><span class="mono">${e(item.old_id)}</span>${item.renamed ? ` → <strong class="mono">${e(item.new_id)}</strong>（已自动重编）` : ""} · ${e(item.title)}（${item.files} 个文件 · ${size(item.bytes)}）</li>`).join("")}</ul>
    <div class="heading-actions">${target.id ? button("select-workspace", `切换到「${target.name}」查看`, "folder", `data-id="${e(target.id)}"`, true) : ""}</div>`,
    null,
    { wide: true, kicker: "跨工作空间转移" },
  );
}
