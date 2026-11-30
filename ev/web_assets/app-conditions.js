"use strict";

function analyzeConditionParams(conditions) {
  const keyOrder = [];
  const valueSets = new Map();
  const metricOrder = [];
  for (const c of conditions) {
    for (const [k, v] of Object.entries(c.params || {})) {
      if (!valueSets.has(k)) {
        keyOrder.push(k);
        valueSets.set(k, new Set());
      }
      valueSets.get(k).add(parameterValue(v));
    }
    for (const k of Object.keys(c.metrics || {})) {
      if (!metricOrder.includes(k)) metricOrder.push(k);
    }
  }
  const varyingKeys = new Set();
  const sharedKeys = new Set();
  for (const k of keyOrder) {
    const presentCount = conditions.filter(
      (c) => c.params && Object.hasOwn(c.params, k),
    ).length;
    if (valueSets.get(k).size > 1 || presentCount < conditions.length) {
      varyingKeys.add(k);
    } else {
      sharedKeys.add(k);
    }
  }
  return { keyOrder, varyingKeys, sharedKeys, metricOrder };
}
function numericParamScore(raw) {
  if (raw == null || raw === "") return null;
  const match = String(raw).trim().match(/^[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/);
  return match ? Number(match[0]) : null;
}
function filteredSortedConditions(meta) {
  const all = (meta.process_conditions || []).map((c, idx) => ({
    ...c,
    _idx: idx + 1,
  }));
  let list = all;
  if (state.condStatusFilter) {
    list = list.filter((c) => (c.status || "pending") === state.condStatusFilter);
  }
  const q = state.condQuery.trim().toLowerCase();
  if (q) {
    list = list.filter((c) => {
      const hay = [
        c.name,
        c.sample,
        c.note,
        conditionStatusInfo[c.status]?.label,
        ...Object.entries(c.params || {}).flatMap(([k, v]) => [k, String(v)]),
        ...Object.entries(c.metrics || {}).flatMap(([k, v]) => [k, String(v)]),
        ...(c.images || []).flatMap((a) => [a.name, a.caption]),
        ...(c.files || []).flatMap((a) => [a.name, a.caption]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }
  if (state.condSort === "status") {
    const order = { best: 0, ok: 1, tuning: 2, pending: 3, failed: 4 };
    list = [...list].sort(
      (a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9),
    );
  } else if (state.condSort.startsWith("param:")) {
    const [, dir, ...rest] = state.condSort.split(":");
    const key = rest.join(":");
    const mult = dir === "desc" ? -1 : 1;
    list = [...list].sort((a, b) => {
      const va = a.params?.[key];
      const vb = b.params?.[key];
      const hasA = va !== undefined && va !== "" && va !== null;
      const hasB = vb !== undefined && vb !== "" && vb !== null;
      if (!hasA && !hasB) return a._idx - b._idx;
      if (!hasA) return 1;
      if (!hasB) return -1;
      const na = numericParamScore(va);
      const nb = numericParamScore(vb);
      if (na !== null && nb !== null && na !== nb) return (na - nb) * mult;
      return String(va).localeCompare(String(vb), "zh-CN", { numeric: true }) * mult;
    });
  }
  return { all, list };
}
function conditionStatusSelectHTML(c) {
  const st = c.status || "pending";
  const ro = nasReadOnly() ? "disabled" : "";
  return `<select class="cond-status-select status-${e(st)}" data-cond-status="${e(c.id)}" aria-label="修改 ${e(c.name)} 状态" ${ro}>${Object.entries(
    conditionStatusInfo,
  )
    .map(
      ([key, info]) =>
        `<option value="${key}" ${st === key ? "selected" : ""}>${info.short}</option>`,
    )
    .join("")}</select>`;
}
function conditionCardHTML(c, analysis, canReorder, totalCount) {
  const st = c.status || "pending";
  const imgs = c.images || [];
  const files = c.files || [];
  const rawActiveIdx = state.condActiveImage.get(c.id) || 0;
  const activeIdx = imgs.length ? Math.min(rawActiveIdx, imgs.length - 1) : 0;
  const hero = imgs[activeIdx];
  const checked = state.condCompare.has(c.id);
  const isPasteTarget = state.condPasteTarget === c.id;
  const entries = Object.entries(c.params || {});
  const varyingEntries = entries.filter(([k]) => analysis.varyingKeys.has(k));
  const sharedEntries = entries.filter(([k]) => !analysis.varyingKeys.has(k));
  const metrics = Object.entries(c.metrics || {});
  const ro = nasReadOnly();

  const mediaHTML = hero
    ? `<div class="cond-media" data-cond-drop="${e(c.id)}">
        <button type="button" class="cond-hero-btn" data-action="condition-lightbox" data-cond="${e(c.id)}" data-index="${activeIdx}" aria-label="放大查看 ${e(hero.name)}">
          <img class="cond-hero-img" src="${e(fileURL(hero.path))}" alt="${e(hero.caption || hero.name)}" loading="lazy" />
          <span class="cond-hero-zoom">${icon("zoom")}放大</span>
        </button>
        <span class="cond-img-badge">${activeIdx + 1} / ${imgs.length}</span>
        ${ro ? "" : `<button type="button" class="cond-quick-add-img" data-action="condition-upload" data-cond="${e(c.id)}" title="继续上传图片到此条件">${icon("plus")}</button>`}
        ${hero.caption ? `<div class="cond-hero-caption" title="${e(hero.caption)}">${scientificHTML(hero.caption)}</div>` : ""}
        <div class="cond-drop-overlay">${icon("upload")}<span>松开即可归档到此条件</span></div>
      </div>
      ${
        imgs.length > 1
          ? `<div class="cond-thumb-strip" role="list" aria-label="条件图片缩略图">${imgs
              .slice(0, 8)
              .map(
                (img, i) =>
                  `<button type="button" class="cond-thumb ${i === activeIdx ? "active" : ""}" data-action="condition-select-thumb" data-cond="${e(c.id)}" data-index="${i}" title="${e(img.caption || img.name)}"><img src="${e(fileURL(img.path))}" alt="${e(img.name)}" loading="lazy" /></button>`,
              )
              .join("")}${imgs.length > 8 ? `<button type="button" class="cond-thumb cond-thumb-more" data-action="condition-lightbox" data-cond="${e(c.id)}" data-index="8">+${imgs.length - 8}</button>` : ""}</div>`
          : ""
      }`
    : `<div class="cond-media cond-media-empty" data-cond-drop="${e(c.id)}">
        <button type="button" class="cond-empty-drop-btn" data-action="condition-upload" data-cond="${e(c.id)}" ${ro ? "disabled" : ""}>
          ${icon("image")}
          <strong>${ro ? "暂无实拍图" : "拖入图片 / 点击上传"}</strong>
          <small>${ro ? "只读模式" : "选中卡片后可 Ctrl+V 直接粘贴截图"}</small>
        </button>
        <div class="cond-drop-overlay">${icon("upload")}<span>松开即可归档到此条件</span></div>
      </div>`;

  const paramsHTML = entries.length
    ? `<div class="cond-params">${varyingEntries
        .map(
          ([k, v]) =>
            `<span class="cond-param-chip varying" title="差异工艺参数"><span class="cond-param-k">${scientificHTML(k)}</span><strong class="cond-param-v">${scientificHTML(parameterValue(v))}</strong></span>`,
        )
        .join("")}${sharedEntries
        .map(
          ([k, v]) =>
            `<span class="cond-param-chip shared" title="公共工艺参数"><span class="cond-param-k">${scientificHTML(k)}</span><strong class="cond-param-v">${scientificHTML(parameterValue(v))}</strong></span>`,
        )
        .join("")}</div>`
    : `<div class="cond-params"><span class="muted cond-empty-hint">未填写工艺参数</span></div>`;

  const metricsHTML = metrics.length
    ? `<div class="cond-metrics">${metrics
        .map(
          ([k, v]) =>
            `<span class="cond-metric-pill"><span>${scientificHTML(k)}</span><b>${scientificHTML(parameterValue(v))}</b></span>`,
        )
        .join("")}</div>`
    : "";

  const filesHTML = files.length
    ? `<div class="cond-files">${files
        .map(
          (f) =>
            `<button type="button" class="cond-file-chip" data-action="preview-file" data-path="${e(f.path)}" title="${e(f.path)}">${icon("file")}<span>${e(f.name)}</span></button>`,
        )
        .join("")}</div>`
    : "";

  return `<article class="condition-card status-${e(st)}${checked ? " selected" : ""}${isPasteTarget ? " paste-active" : ""}" data-cond-id="${e(c.id)}" data-cond-drop="${e(c.id)}" tabindex="0">
    <header class="cond-card-head">
      <label class="cond-check-wrap" title="勾选以并排对比">
        <input type="checkbox" data-cond-compare="${e(c.id)}" ${checked ? "checked" : ""} aria-label="勾选对比 ${e(c.name)}" />
        <span class="cond-index">#${String(c._idx).padStart(2, "0")}</span>
      </label>
      <div class="cond-title-wrap">
        <h3 class="cond-title" title="${e(c.name)}">${scientificHTML(c.name)}</h3>
        ${c.sample ? `<span class="cond-sample">${scientificHTML(c.sample)}</span>` : ""}
      </div>
      ${conditionStatusSelectHTML(c)}
    </header>
    ${mediaHTML}
    <div class="cond-card-body">
      ${paramsHTML}
      ${metricsHTML}
      ${c.note ? `<p class="cond-note" title="${e(c.note)}">${scientificHTML(c.note)}</p>` : ""}
      ${filesHTML}
    </div>
    <footer class="cond-card-foot">
      <div class="cond-foot-left">
        <button type="button" class="cond-action-btn" data-action="edit-condition" data-cond="${e(c.id)}">${icon("edit")}编辑</button>
        <button type="button" class="cond-action-btn" data-action="clone-condition" data-cond="${e(c.id)}" title="复制此组参数快速新建下一组">${icon("copy")}复制</button>
        <button type="button" class="cond-action-btn" data-action="condition-upload" data-cond="${e(c.id)}" title="直接上传图片或数据文件">${icon("upload")}传图</button>
        <button type="button" class="cond-action-btn" data-action="condition-pick" data-cond="${e(c.id)}" title="关联本实验已导入的文件">${icon("folder")}关联</button>
      </div>
      <div class="cond-foot-right">
        ${
          canReorder
            ? `<button type="button" class="cond-icon-btn" data-action="condition-move-prev" data-cond="${e(c.id)}" ${c._idx === 1 ? "disabled" : ""} aria-label="前移" title="前移">${icon("chevronLeft")}</button><button type="button" class="cond-icon-btn" data-action="condition-move-next" data-cond="${e(c.id)}" ${c._idx === totalCount ? "disabled" : ""} aria-label="后移" title="后移">${icon("chevronRight")}</button>`
            : ""
        }
        <button type="button" class="cond-icon-btn danger" data-action="delete-condition" data-cond="${e(c.id)}" aria-label="删除 ${e(c.name)}" title="删除此条件">${icon("trash")}</button>
      </div>
    </footer>
  </article>`;
}
function conditionMatrixTableHTML(list, analysis) {
  const paramCols = [
    ...analysis.keyOrder.filter((k) => analysis.varyingKeys.has(k)),
    ...analysis.keyOrder.filter((k) => !analysis.varyingKeys.has(k)),
  ];
  const metricCols = analysis.metricOrder;
  return `<section class="panel"><div class="table-wrap cond-matrix-wrap"><table class="cond-matrix-table"><thead><tr>
    <th class="col-select"><span class="sr-only">对比</span></th>
    <th>工艺条件 / 样品</th>
    <th>状态</th>
    <th>图片 / 附件</th>
    ${paramCols.map((k) => `<th class="${analysis.varyingKeys.has(k) ? "varying-col" : ""}">${scientificHTML(k)}</th>`).join("")}
    ${metricCols.map((k) => `<th class="metric-col">${scientificHTML(k)}</th>`).join("")}
    <th>观察备注</th>
    <th>操作</th>
  </tr></thead><tbody>${list
    .map((c) => {
      const checked = state.condCompare.has(c.id);
      const imgs = c.images || [];
      const files = c.files || [];
      return `<tr data-cond-id="${e(c.id)}" data-cond-drop="${e(c.id)}" class="${checked ? "selected" : ""}">
        <td class="col-select"><input type="checkbox" data-cond-compare="${e(c.id)}" ${checked ? "checked" : ""} aria-label="勾选对比 ${e(c.name)}" /></td>
        <td><div class="cond-table-name"><span class="cond-index">#${String(c._idx).padStart(2, "0")}</span><strong>${scientificHTML(c.name)}</strong>${c.sample ? `<small>${scientificHTML(c.sample)}</small>` : ""}</div></td>
        <td>${conditionStatusSelectHTML(c)}</td>
        <td><div class="cond-table-media">${imgs
          .slice(0, 4)
          .map(
            (img, idx) =>
              `<button type="button" class="cond-table-thumb" data-action="condition-lightbox" data-cond="${e(c.id)}" data-index="${idx}" title="${e(img.caption || img.name)}"><img src="${e(fileURL(img.path))}" alt="${e(img.name)}" loading="lazy" /></button>`,
          )
          .join("")}${imgs.length > 4 ? `<button type="button" class="cond-table-more" data-action="condition-lightbox" data-cond="${e(c.id)}" data-index="4">+${imgs.length - 4}</button>` : ""}${files.length ? `<span class="cond-table-filecount" title="数据文件">${icon("file")}${files.length}</span>` : ""}<button type="button" class="cond-icon-btn" data-action="condition-upload" data-cond="${e(c.id)}" title="上传图片/文件">${icon("plus")}</button></div></td>
        ${paramCols.map((k) => `<td class="${analysis.varyingKeys.has(k) ? "varying-cell" : ""}">${c.params && Object.hasOwn(c.params, k) ? scientificHTML(parameterValue(c.params[k])) : '<span class="muted">—</span>'}</td>`).join("")}
        ${metricCols.map((k) => `<td>${c.metrics && Object.hasOwn(c.metrics, k) ? scientificHTML(parameterValue(c.metrics[k])) : '<span class="muted">—</span>'}</td>`).join("")}
        <td class="cond-table-note">${c.note ? scientificHTML(c.note) : '<span class="muted">—</span>'}</td>
        <td><div class="table-actions"><button type="button" class="icon-button" data-action="edit-condition" data-cond="${e(c.id)}" title="编辑">${icon("edit")}</button><button type="button" class="icon-button" data-action="clone-condition" data-cond="${e(c.id)}" title="复制参数">${icon("copy")}</button><button type="button" class="icon-button" data-action="delete-condition" data-cond="${e(c.id)}" title="删除">${icon("trash")}</button></div></td>
      </tr>`;
    })
    .join("")}</tbody></table></div></section>`;
}
function conditionsSection(meta) {
  const { all, list } = filteredSortedConditions(meta);
  // Keep compare selection valid for current experiment
  const validIds = new Set(all.map((c) => c.id));
  for (const id of [...state.condCompare]) {
    if (!validIds.has(id)) state.condCompare.delete(id);
  }
  const baseParams = Object.entries(meta.params || {});
  const baselineBar = baseParams.length
    ? `<div class="cond-baseline-strip"><span class="cond-baseline-label">${icon("pin")}基准参数</span><div class="cond-baseline-items">${baseParams
        .slice(0, 8)
        .map(
          ([k, v]) =>
            `<span class="cond-baseline-chip"><span>${scientificHTML(k)}</span><b>${scientificHTML(parameterValue(v))}</b></span>`,
        )
        .join("")}${baseParams.length > 8 ? `<span class="muted">+${baseParams.length - 8} 项</span>` : ""}</div><button type="button" class="text-button" data-action="edit-parameters">编辑基准</button></div>`
    : "";

  if (!all.length) {
    return `${baselineBar}<section class="panel cond-empty-workspace">
      <div class="cond-empty-inner">
        <div class="cond-empty-icon">${icon("grid")}</div>
        <h2>在同一实验内管理多组工艺参数与实拍图</h2>
        <p>把不同温度、时间、功率、转速或配比设为独立的<strong>矩形条件块</strong>，直接把显微镜 / SEM / 外观照片拖到对应卡片上，一键并排对比参数差异与效果。</p>
        <div class="cond-empty-actions">
          ${button("add-condition", "添加第一组工艺条件", "plus", "", true)}
          ${button("batch-conditions", "批量生成参数矩阵", "sparkles")}
          ${baseParams.length ? button("seed-condition-from-params", "从现有基准参数创建", "copy") : ""}
        </div>
      </div>
    </section>`;
  }

  const analysis = analyzeConditionParams(all);
  const counts = { all: all.length };
  for (const k of Object.keys(conditionStatusInfo)) {
    counts[k] = all.filter((c) => (c.status || "pending") === k).length;
  }
  const compareCount = state.condCompare.size;
  const canReorder =
    !state.condStatusFilter && !state.condQuery.trim() && !state.condSort && !nasReadOnly();

  const sortOptions = [
    `<option value="" ${state.condSort === "" ? "selected" : ""}>默认顺序</option>`,
    `<option value="status" ${state.condSort === "status" ? "selected" : ""}>按评估状态（最优优先）</option>`,
    ...analysis.keyOrder.flatMap((k) => [
      `<option value="param:asc:${e(k)}" ${state.condSort === "param:asc:" + k ? "selected" : ""}>按「${e(k)}」升序</option>`,
      `<option value="param:desc:${e(k)}" ${state.condSort === "param:desc:" + k ? "selected" : ""}>按「${e(k)}」降序</option>`,
    ]),
  ].join("");

  const layoutBtns = [
    ["grid-2", "2列大图", "grid"],
    ["grid-3", "3列标准", "grid"],
    ["grid-4", "4列紧凑", "grid"],
    ["table", "对照表", "list"],
  ]
    .map(
      ([mode, label, ic]) =>
        `<button type="button" class="cond-layout-btn ${state.condLayout === mode ? "active" : ""}" data-action="condition-layout" data-layout="${mode}" title="${label}">${icon(ic)}<span>${label}</span></button>`,
    )
    .join("");

  const filterPills = [
    ["", `全部`, counts.all],
    ...Object.entries(conditionStatusInfo).map(([key, info]) => [
      key,
      info.short,
      counts[key],
    ]),
  ]
    .filter(([key, , count]) => key === "" || count > 0 || state.condStatusFilter === key)
    .map(
      ([key, label, count]) =>
        `<button type="button" class="cond-filter-pill ${state.condStatusFilter === key ? "active" : ""}${key ? " status-" + key : ""}" data-action="condition-filter-status" data-status="${key}">${label} <span>${count}</span></button>`,
    )
    .join("");

  const body = list.length
    ? state.condLayout === "table"
      ? conditionMatrixTableHTML(list, analysis)
      : `<div class="condition-grid layout-${e(state.condLayout)}">${list
          .map((c) => conditionCardHTML(c, analysis, canReorder, all.length))
          .join("")}</div>`
    : `<section class="panel">${empty("没有匹配的工艺条件", "清空筛选词或切换状态即可查看全部条件。", '<button type="button" class="button" data-action="condition-reset-filters">显示全部条件</button>')}</section>`;

  const exportScopeLabel =
    compareCount > 0
      ? `已选 ${compareCount} 组`
      : list.length < all.length
        ? `当前筛选 ${list.length} 组`
        : `全部 ${all.length} 组`;
  const exportMenu = `<details class="experiment-reuse cond-export-menu"><summary class="button small">${icon("export")}导出表格</summary><div class="reuse-menu"><p class="cond-export-scope">导出范围：<strong>${exportScopeLabel}</strong></p>${button("condition-export-xlsx", "导出 Excel (.xlsx)", "download")}${button("condition-export-csv", "导出 CSV (.csv)", "download")}${button("condition-export-md", "导出 Markdown (.md)", "download")}${button("condition-copy-md", "复制 Markdown 表格", "copy")}</div></details>`;

  return `${baselineBar}
  <div class="cond-toolbar">
    <div class="cond-toolbar-row">
      <div class="cond-filter-pills" role="group" aria-label="按条件状态筛选">${filterPills}</div>
      <div class="cond-toolbar-actions">
        <button type="button" class="button small ${compareCount >= 2 ? "primary" : ""}" id="cond-compare-btn" data-action="compare-conditions" ${compareCount < 2 ? "disabled" : ""} title="勾选 2–4 个条件卡片并排对比">${icon("compare")}并排对比${compareCount ? ` (${compareCount})` : ""}</button>
        ${compareCount ? '<button type="button" class="text-button" data-action="clear-cond-compare">清空勾选</button>' : ""}
        ${exportMenu}
        ${button("batch-conditions", "批量矩阵", "sparkles")}
        ${button("add-condition", "添加条件", "plus", "", true)}
      </div>
    </div>
    <div class="cond-toolbar-row cond-toolbar-sub">
      <div class="toolbar-group">
        <div class="search-box cond-search-box">${icon("search")}<input id="cond-query" value="${e(state.condQuery)}" placeholder="筛选参数、样品、备注或文件名…" aria-label="筛选工艺条件" /></div>
        <select id="cond-sort" class="cond-sort-select" aria-label="工艺条件排序">${sortOptions}</select>
      </div>
      <div class="toolbar-group">
        <span class="cond-paste-hint muted">${icon("info")}拖图到任意矩形块直接上传 · 选中卡片可 Ctrl+V 贴图</span>
        <div class="cond-layout-switch" role="group" aria-label="排列方式">${layoutBtns}</div>
      </div>
    </div>
  </div>
  ${body}`;
}

function refreshConditionsView() {
  if (state.view !== "experiment" || state.tab !== "conditions" || !state.meta)
    return;
  const panel = $("detail-panel");
  if (!panel) return;
  panel.innerHTML = conditionsSection(state.meta);
  const tabBtn = $("detail-tab-conditions");
  if (tabBtn)
    tabBtn.textContent = `工艺条件 · ${(state.meta.process_conditions || []).length}`;
  const filesBtn = $("detail-tab-files");
  if (filesBtn)
    filesBtn.textContent = `文件资料 · ${state.meta.file_count || 0}`;
  hydratePage();
  applyNASReadOnly();
}
function pickLocalFiles(onSelected, accept = "") {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  if (accept) input.accept = accept;
  input.addEventListener("change", () => {
    if (input.files?.length) onSelected(input.files);
  });
  input.click();
}
async function quickUploadToCondition(condId, fileList) {
  const files = [...(fileList || [])];
  if (!files.length || !state.meta || nasReadOnly()) return;
  const cond = (state.meta.process_conditions || []).find(
    (c) => c.id === condId,
  );
  if (!cond) return;
  const card = document.querySelector(`.condition-card[data-cond-id="${condId}"]`);
  card?.classList.add("uploading");
  toast(`正在上传 ${files.length} 个文件到「${cond.name}」…`);
  try {
    const uploadIds = [];
    for (const file of files) {
      const uploaded = await uploadFile(
        { file, relative: file.name, tagsText: cond.name },
        state.expId,
        false,
      );
      uploadIds.push(uploaded.id);
    }
    const updated = await runAction("conditions.attach", {
      exp_id: state.expId,
      expected_revision: state.meta.revision,
      cond_id: condId,
      upload_ids: uploadIds,
    });
    state.meta = updated;
    const newCond = (updated.process_conditions || []).find(
      (c) => c.id === condId,
    );
    if (newCond?.images?.length) {
      state.condActiveImage.set(condId, newCond.images.length - 1);
    }
    refreshConditionsView();
    toast(`已归档 ${files.length} 个文件到「${cond.name}」`);
  } catch (error) {
    toast("上传失败：" + errorText(error), true);
    await renderPage();
  } finally {
    card?.classList.remove("uploading");
  }
}
async function quickImportFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length || !state.expId || nasReadOnly()) return;
  toast(`正在上传并导入 ${files.length} 个文件…`);
  try {
    const uploadIds = [];
    for (const file of files) {
      const uploaded = await uploadFile(
        { file, relative: file.name, tagsText: "" },
        state.expId,
        false,
      );
      uploadIds.push(uploaded.id);
    }
    const result = await runAction("files.import", {
      exp_id: state.expId,
      upload_ids: uploadIds,
      role: "auto",
      deduplicate: true,
    });
    toast(
      `已导入 ${result.imported.length} 个${result.duplicates.length ? `，重复跳过 ${result.duplicates.length} 个` : ""}`,
    );
    await renderPage();
  } catch (error) {
    toast("导入失败：" + errorText(error), true);
  }
}
function kvRowHTML(prefix, key = "", value = "", keyPh = "参数名称", valPh = "参数值") {
  return `<div class="parameter-row cond-kv-row" data-kv-group="${prefix}"><input name="${prefix}_key" data-scientific aria-label="${keyPh}" value="${e(key)}" placeholder="${keyPh}"><input name="${prefix}_value" data-scientific aria-label="${valPh}" value="${e(value)}" placeholder="${valPh}"><button type="button" class="icon-button" data-action="remove-parameter" aria-label="删除行">${icon("close")}</button></div>`;
}
function collectKVRows(containerId) {
  const out = {};
  const seen = new Set();
  const container = $(containerId);
  if (!container) return out;
  for (const row of container.querySelectorAll(".cond-kv-row")) {
    const [kInput, vInput] = row.querySelectorAll("input");
    const k = (kInput?.value || "").trim();
    const v = (vInput?.value || "").trim();
    if (!k && !v) continue;
    if (!k) throw new Error("参数或指标名称不能为空");
    if (seen.has(k)) throw new Error(`存在重复名称：${k}`);
    seen.add(k);
    out[k] = v;
  }
  return out;
}
function autoNameFromParams(params) {
  const entries = Object.entries(params || {}).filter(([, v]) => String(v || "").trim());
  if (!entries.length) return "";
  return entries
    .slice(0, 3)
    .map(([, v]) => String(v).trim())
    .join(" · ");
}
async function openConditionEditor(condId = "", { cloneFromId = "" } = {}) {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  state.meta = meta;
  const list = meta.process_conditions || [];
  const editing = condId ? list.find((c) => c.id === condId) : null;
  const cloning = cloneFromId ? list.find((c) => c.id === cloneFromId) : null;
  if (condId && !editing) throw new Error("工艺条件不存在，请刷新页面");
  const lastCond = list.at(-1);

  let initName = "";
  let initSample = "";
  let initStatus = "pending";
  let initParams = {};
  let initMetrics = {};
  let initNote = "";
  let currentImages = [];
  let currentFiles = [];

  if (editing) {
    initName = editing.name || "";
    initSample = editing.sample || "";
    initStatus = editing.status || "pending";
    initParams = { ...(editing.params || {}) };
    initMetrics = { ...(editing.metrics || {}) };
    initNote = editing.note || "";
    currentImages = (editing.images || []).map((a) => ({ ...a }));
    currentFiles = (editing.files || []).map((a) => ({ ...a }));
  } else if (cloning) {
    initName = `${cloning.name} (新)`;
    initSample = "";
    initStatus = "pending";
    initParams = { ...(cloning.params || {}) };
    initMetrics = Object.fromEntries(Object.keys(cloning.metrics || {}).map((k) => [k, ""]));
  } else if (lastCond) {
    initParams = { ...(lastCond.params || {}) };
    initMetrics = Object.fromEntries(Object.keys(lastCond.metrics || {}).map((k) => [k, ""]));
  } else if (meta.params && Object.keys(meta.params).length) {
    initParams = { ...meta.params };
  }

  const pendingFiles = [];

  const renderEditorAttachments = () => {
    const imgBox = $("cond-edit-images");
    const fileBox = $("cond-edit-files");
    const pendingBox = $("cond-edit-pending");
    if (imgBox) {
      imgBox.innerHTML = currentImages.length
        ? `<div class="cond-edit-img-grid">${currentImages
            .map(
              (img, i) => `<div class="cond-edit-img-card" data-img-index="${i}">
                <div class="cond-edit-img-thumb">
                  <img src="${e(fileURL(img.path))}" alt="${e(img.name)}" loading="lazy" />
                  ${i === 0 ? '<span class="cond-cover-tag">封面</span>' : `<button type="button" class="cond-cover-btn" data-edit-cover="${i}">设为封面</button>`}
                  <button type="button" class="cond-remove-img-btn" data-edit-remove-img="${i}" title="移出此条件（磁盘原文件保留）">${icon("close")}</button>
                </div>
                <input type="text" class="cond-caption-input" data-edit-caption="${i}" value="${e(img.caption || "")}" placeholder="图片说明，如 500x SEM" aria-label="${e(img.name)} 说明" />
              </div>`,
            )
            .join("")}</div>`
        : '<p class="field-hint">尚未关联图片，可在下方拖拽、选择或按 Ctrl+V 粘贴截图。</p>';
    }
    if (fileBox) {
      fileBox.innerHTML = currentFiles.length
        ? `<div class="cond-files">${currentFiles
            .map(
              (f, i) => `<span class="cond-file-chip">${icon("file")}<span>${e(f.name)}</span><button type="button" class="cond-chip-x" data-edit-remove-file="${i}" aria-label="移出 ${e(f.name)}">×</button></span>`,
            )
            .join("")}</div>`
        : "";
    }
    if (pendingBox) {
      pendingBox.innerHTML = pendingFiles.length
        ? `<div class="cond-pending-list">${pendingFiles
            .map(
              (f, i) => `<span class="cond-pending-chip">${icon("upload")}<span>${e(f.name)} (${size(f.size)})</span><button type="button" class="cond-chip-x" data-edit-remove-pending="${i}" aria-label="取消上传 ${e(f.name)}">×</button></span>`,
            )
            .join("")}</div>`
        : "";
    }
  };

  const paramRowsHTML =
    Object.entries(initParams)
      .map(([k, v]) => kvRowHTML("cparam", k, parameterValue(v) === "未填写" ? "" : String(v), "工艺参数名，如 退火温度", "参数值，如 350 °C"))
      .join("") || kvRowHTML("cparam", "", "", "工艺参数名，如 退火温度", "参数值，如 350 °C");
  const metricRowsHTML =
    Object.entries(initMetrics)
      .map(([k, v]) => kvRowHTML("cmetric", k, v == null ? "" : String(v), "测量指标，如 迁移率", "数值与单位"))
      .join("") || kvRowHTML("cmetric", "", "", "测量指标，如 迁移率", "数值与单位");

  const html = `<div class="form-grid">
    <div class="form-field wide">
      <div class="cond-name-label-row"><label for="cond-field-name">条件名称 *</label><button type="button" class="text-button" id="cond-auto-name">${icon("sparkles")}按参数自动命名</button></div>
      <input id="cond-field-name" name="name" data-scientific value="${e(initName)}" placeholder="例如 350 °C · 20 min 或 功率 120 W" required />
    </div>
    <div class="form-field"><label for="cond-field-sample">样品 / 晶圆子编号</label><input id="cond-field-sample" name="sample" data-scientific value="${e(initSample)}" placeholder="例如 S12-A2（选填）" /></div>
    <div class="form-field"><label for="cond-field-status">条件评估状态</label><select id="cond-field-status" name="status">${Object.entries(
      conditionStatusInfo,
    )
      .map(
        ([k, info]) =>
          `<option value="${k}" ${initStatus === k ? "selected" : ""}>${info.short}</option>`,
      )
      .join("")}</select></div>
  </div>
  <div class="form-divider">工艺参数（变化参数将自动在矩形块高亮）</div>
  <div id="cond-param-rows">${paramRowsHTML}</div>
  <button type="button" class="button small" id="cond-add-param">${icon("plus")}添加工艺参数</button>
  <div class="form-divider">结果指标（选填，如膜厚、迁移率、粗糙度、良率）</div>
  <div id="cond-metric-rows">${metricRowsHTML}</div>
  <button type="button" class="button small" id="cond-add-metric">${icon("plus")}添加结果指标</button>
  <div class="form-divider">现场现象与观察备注</div>
  <div class="form-field"><textarea id="cond-field-note" name="note" data-scientific rows="3" placeholder="记录形貌特征、均匀性、异常现象等…">${e(initNote)}</textarea></div>
  <div class="form-divider">实拍图与数据文件</div>
  <div id="cond-edit-images"></div>
  <div id="cond-edit-files"></div>
  <div id="cond-editor-drop" class="cond-editor-drop">
    ${icon("upload")}
    <div><strong>拖入图片 / 文件，点此选择，或直接按 Ctrl+V 粘贴截图</strong><small>支持多选；保存时自动归档并计算 SHA256</small></div>
    <button type="button" class="button small" id="cond-editor-choose">选择文件</button>
  </div>
  <div id="cond-edit-pending"></div>`;

  openDialog(
    editing ? `编辑工艺条件 · ${editing.name}` : cloning ? "复制参数新建条件" : "添加工艺条件",
    html,
    async () => {
      const name = ($("cond-field-name").value || "").trim();
      if (!name) throw new Error("请填写工艺条件名称");
      const params = collectKVRows("cond-param-rows");
      const metrics = collectKVRows("cond-metric-rows");
      const uploadIds = [];
      for (const file of pendingFiles) {
        const uploaded = await uploadFile(
          { file, relative: file.name, tagsText: name },
          state.expId,
          false,
        );
        uploadIds.push(uploaded.id);
      }
      const payload = {
        exp_id: state.expId,
        expected_revision: meta.revision,
        name,
        sample: ($("cond-field-sample").value || "").trim(),
        status: $("cond-field-status").value,
        params,
        metrics,
        note: ($("cond-field-note").value || "").trim(),
        images: currentImages,
        files: currentFiles,
        upload_ids: uploadIds,
      };
      if (editing) payload.id = editing.id;
      const updated = await runAction("conditions.save", payload);
      state.meta = updated;
      closeDialog(true);
      toast(editing ? "工艺条件已更新" : "工艺条件已添加");
      refreshConditionsView();
    },
    { wide: true, label: editing ? "保存修改" : "保存条件", kicker: "工艺条件矩阵" },
  );

  renderEditorAttachments();
  const addPending = (files) => {
    for (const f of files || []) pendingFiles.push(f);
    if (state.dialog) state.dialog.dirty = true;
    renderEditorAttachments();
  };
  state.dialog.onPasteFiles = addPending;

  $("cond-add-param").addEventListener("click", () => {
    $("cond-param-rows").insertAdjacentHTML(
      "beforeend",
      kvRowHTML("cparam", "", "", "工艺参数名", "参数值"),
    );
    setupScientificInputs();
    $("cond-param-rows").lastElementChild?.querySelector("input")?.focus();
  });
  $("cond-add-metric").addEventListener("click", () => {
    $("cond-metric-rows").insertAdjacentHTML(
      "beforeend",
      kvRowHTML("cmetric", "", "", "测量指标", "数值与单位"),
    );
    setupScientificInputs();
    $("cond-metric-rows").lastElementChild?.querySelector("input")?.focus();
  });
  $("cond-auto-name").addEventListener("click", () => {
    try {
      const p = collectKVRows("cond-param-rows");
      const generated = autoNameFromParams(p);
      if (!generated) {
        toast("请先填写至少一项工艺参数值", true);
        return;
      }
      $("cond-field-name").value = generated;
      $("cond-field-name").dispatchEvent(new Event("input", { bubbles: true }));
    } catch (error) {
      toast(errorText(error), true);
    }
  });
  $("cond-editor-choose").addEventListener("click", () => pickLocalFiles(addPending));
  const dropZone = $("cond-editor-drop");
  dropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropZone.classList.remove("drag-over");
    if (event.dataTransfer?.files?.length) addPending(event.dataTransfer.files);
  });

  const ac = new AbortController();
  state.dialog.cleanup = () => ac.abort();
  $("dialog-content").addEventListener(
    "click",
    (event) => {
      const coverBtn = event.target.closest("[data-edit-cover]");
      if (coverBtn) {
        const idx = Number(coverBtn.dataset.editCover);
        if (idx > 0 && idx < currentImages.length) {
          const [moved] = currentImages.splice(idx, 1);
          currentImages.unshift(moved);
          if (state.dialog) state.dialog.dirty = true;
          renderEditorAttachments();
        }
        return;
      }
      const rmImg = event.target.closest("[data-edit-remove-img]");
      if (rmImg) {
        currentImages.splice(Number(rmImg.dataset.editRemoveImg), 1);
        if (state.dialog) state.dialog.dirty = true;
        renderEditorAttachments();
        return;
      }
      const rmFile = event.target.closest("[data-edit-remove-file]");
      if (rmFile) {
        currentFiles.splice(Number(rmFile.dataset.editRemoveFile), 1);
        if (state.dialog) state.dialog.dirty = true;
        renderEditorAttachments();
        return;
      }
      const rmPending = event.target.closest("[data-edit-remove-pending]");
      if (rmPending) {
        pendingFiles.splice(Number(rmPending.dataset.editRemovePending), 1);
        renderEditorAttachments();
      }
    },
    { signal: ac.signal },
  );
  $("dialog-content").addEventListener(
    "input",
    (event) => {
      const cap = event.target.closest("[data-edit-caption]");
      if (cap) {
        const idx = Number(cap.dataset.editCaption);
        if (currentImages[idx]) currentImages[idx].caption = cap.value;
      }
    },
    { signal: ac.signal },
  );
}
function condAxisRowHTML(name = "", values = "") {
  return `<div class="template-axis-row cond-axis-row"><input type="text" data-axis-name value="${e(name)}" placeholder="变化参数名，如 退火温度" aria-label="变化参数名"><input type="text" data-axis-values value="${e(values)}" placeholder="多个取值用逗号隔开，如 300 °C, 350 °C, 400 °C" aria-label="参数取值列表"><button type="button" class="icon-button" data-action="cond-remove-axis" aria-label="删除变量">${icon("close")}</button></div>`;
}
async function openBatchConditionsModal() {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  state.meta = meta;
  const remaining = Math.max(0, 100 - (meta.process_conditions || []).length);
  if (remaining === 0) throw new Error("当前实验已达 100 组工艺条件上限");
  const baseParams = meta.params || {};
  const html = `<p class="field-hint">在当前实验内快速生成一组工艺条件矩形块（例如 3 个温度 × 2 个时长 = 6 块），生成后直接往各矩形块拖入实拍图即可。</p>
  <div class="form-divider">变化参数组合（最多 3 个维度，单次最多生成 ${Math.min(60, remaining)} 组）</div>
  <div id="cond-batch-axes">${condAxisRowHTML("退火温度", "300 °C, 350 °C, 400 °C")}${condAxisRowHTML("保持时间", "10 min, 20 min")}</div>
  <button type="button" class="button small" id="cond-batch-add-axis">${icon("plus")}添加变化参数</button>
  <div class="form-grid cond-batch-options">
    <div class="form-field"><label for="cond-batch-sample-prefix">样品子编号前缀（选填）</label><input id="cond-batch-sample-prefix" value="${e(meta.device ? meta.device + "-" : "")}" placeholder="如 S12-，自动生成 S12-1, S12-2…" /></div>
    <div class="form-field"><label class="checkbox-label cond-batch-check"><input id="cond-batch-inherit" type="checkbox" ${Object.keys(baseParams).length ? "checked" : ""}>继承实验公共基准参数（${Object.keys(baseParams).length} 项）</label></div>
  </div>
  <div class="form-divider">预览将生成的矩形条件块</div>
  <div id="cond-batch-preview" class="cond-batch-preview"></div>`;

  const buildBatchItems = () => {
    const axes = [];
    for (const row of document.querySelectorAll("#cond-batch-axes .cond-axis-row")) {
      const name = row.querySelector("[data-axis-name]").value.trim();
      const rawVals = row.querySelector("[data-axis-values]").value;
      const vals = rawVals
        .split(/[,，;\n；]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!name && !vals.length) continue;
      if (!name || !vals.length)
        throw new Error("请完整填写变化参数的名称与取值列表");
      axes.push({ name, vals });
    }
    if (!axes.length) throw new Error("请至少填写一个变化参数及其取值");
    let combos = [{}];
    for (const axis of axes) {
      const next = [];
      for (const combo of combos) {
        for (const val of axis.vals) {
          next.push({ ...combo, [axis.name]: val });
          if (next.length > Math.min(60, remaining))
            throw new Error(`组合总数超过上限（最多 ${Math.min(60, remaining)} 组）`);
        }
      }
      combos = next;
    }
    const inherit = $("cond-batch-inherit")?.checked;
    const prefix = ($("cond-batch-sample-prefix")?.value || "").trim();
    const startIdx = (meta.process_conditions || []).length;
    return combos.map((combo, idx) => ({
      name: Object.values(combo).join(" · "),
      sample: prefix ? `${prefix}${startIdx + idx + 1}` : "",
      status: "pending",
      params: inherit ? { ...baseParams, ...combo } : combo,
    }));
  };

  const updatePreview = () => {
    const box = $("cond-batch-preview");
    const submit = $("dialog-submit");
    if (!box) return;
    try {
      const items = buildBatchItems();
      box.innerHTML = `<p class="field-hint">将生成 <strong>${items.length}</strong> 个矩形条件块：</p><div class="cond-batch-chips">${items
        .map(
          (it, i) =>
            `<span class="cond-batch-chip"><b>#${i + 1}</b> ${scientificHTML(it.name)}${it.sample ? ` <small>(${e(it.sample)})</small>` : ""}</span>`,
        )
        .join("")}</div>`;
      submit.disabled = false;
      submit.textContent = `确认生成 ${items.length} 组条件`;
      $("dialog-error").hidden = true;
    } catch (error) {
      box.innerHTML = `<p class="inline-error">${e(errorText(error))}</p>`;
      submit.disabled = true;
      submit.textContent = "确认生成";
    }
  };

  openDialog(
    "批量生成工艺条件矩阵",
    html,
    async () => {
      const items = buildBatchItems();
      const updated = await runAction("conditions.batch", {
        exp_id: state.expId,
        expected_revision: meta.revision,
        items,
      });
      state.meta = updated;
      closeDialog(true);
      toast(`已批量生成 ${items.length} 组工艺条件`);
      refreshConditionsView();
    },
    { wide: true, label: "确认生成", kicker: "工艺矩阵" },
  );
  const ac = new AbortController();
  state.dialog.cleanup = () => ac.abort();
  updatePreview();
  $("dialog-content").addEventListener("input", updatePreview, { signal: ac.signal });
  $("dialog-content").addEventListener("change", updatePreview, { signal: ac.signal });
  $("cond-batch-add-axis").addEventListener("click", () => {
    if (document.querySelectorAll("#cond-batch-axes .cond-axis-row").length >= 3) {
      toast("最多同时组合 3 个变化参数", true);
      return;
    }
    $("cond-batch-axes").insertAdjacentHTML("beforeend", condAxisRowHTML());
    updatePreview();
  });
  $("dialog-content").addEventListener(
    "click",
    (event) => {
      const rm = event.target.closest('[data-action="cond-remove-axis"]');
      if (rm) {
        rm.closest(".cond-axis-row").remove();
        updatePreview();
      }
    },
    { signal: ac.signal },
  );
}
async function openConditionFilePicker(condId) {
  const [meta, fileRes] = await Promise.all([
    api("experiment?" + query({ exp_id: state.expId })),
    api("files?" + query({ exp_id: state.expId, limit: 500 })),
  ]);
  state.meta = meta;
  const cond = (meta.process_conditions || []).find((c) => c.id === condId);
  if (!cond) throw new Error("工艺条件不存在");
  const already = new Set([
    ...(cond.images || []).map((a) => a.path),
    ...(cond.files || []).map((a) => a.path),
  ]);
  const candidates = fileRes.items.filter((f) => !f.missing && !already.has(f.relpath));
  const picked = new Set();

  const renderCandidates = (kw = "") => {
    const q = kw.trim().toLowerCase();
    const shown = q
      ? candidates.filter((f) =>
          (f.relpath + " " + (f.tags || []).join(" ")).toLowerCase().includes(q),
        )
      : candidates;
    $("cond-pick-list").innerHTML = shown.length
      ? `<div class="cond-pick-grid">${shown
          .map((f) => {
            const isImg = kind(f.relpath) === "图片";
            const name = f.relpath.split("/").pop();
            const checked = picked.has(f.relpath);
            return `<label class="cond-pick-item ${checked ? "checked" : ""}">
              <input type="checkbox" data-pick-path="${e(f.relpath)}" ${checked ? "checked" : ""} />
              <div class="cond-pick-thumb">${isImg ? `<img src="${e(fileURL(f.relpath))}" alt="${e(name)}" loading="lazy" />` : `<div class="file-grid-placeholder">${kindIcon(f.relpath)}</div>`}</div>
              <div class="cond-pick-meta"><strong title="${e(f.relpath)}">${e(name)}</strong><small>${size(f.size)}</small></div>
            </label>`;
          })
          .join("")}</div>`
      : '<p class="field-hint">没有可关联的其他文件，可直接拖拽或点击「传图」上传新文件。</p>';
  };

  openDialog(
    `为「${cond.name}」关联实验资料`,
    `<p class="field-hint">从当前实验已有资料中勾选关联，不会重复复制原文件。</p>
    <div class="search-box cond-pick-search">${icon("search")}<input id="cond-pick-query" data-picker-filter placeholder="按文件名或标签筛选…" /></div>
    <div id="cond-pick-list"></div>`,
    async () => {
      if (!picked.size) throw new Error("请至少勾选一个文件");
      const updated = await runAction("conditions.attach", {
        exp_id: state.expId,
        expected_revision: meta.revision,
        cond_id: condId,
        existing_paths: [...picked],
      });
      state.meta = updated;
      closeDialog(true);
      toast(`已关联 ${picked.size} 个文件到「${cond.name}」`);
      refreshConditionsView();
    },
    { wide: true, label: "关联所选文件", kicker: "文件资料库" },
  );
  renderCandidates();
  $("cond-pick-query").addEventListener("input", (event) =>
    renderCandidates(event.target.value),
  );
  $("cond-pick-list").addEventListener("change", (event) => {
    const cb = event.target.closest("[data-pick-path]");
    if (!cb) return;
    if (cb.checked) picked.add(cb.dataset.pickPath);
    else picked.delete(cb.dataset.pickPath);
    cb.closest(".cond-pick-item")?.classList.toggle("checked", cb.checked);
  });
}
function openConditionCompare() {
  const all = state.meta?.process_conditions || [];
  const selected = all.filter((c) => state.condCompare.has(c.id));
  if (selected.length < 2) {
    toast("请先勾选至少 2 个工艺条件矩形块", true);
    return;
  }
  const analysis = analyzeConditionParams(selected);
  const activeImgIdx = new Map(selected.map((c) => [c.id, state.condActiveImage.get(c.id) || 0]));

  const paramRows = analysis.keyOrder
    .map((k) => {
      const diff = analysis.varyingKeys.has(k);
      return `<tr class="${diff ? "compare-diff-row" : ""}"><th>${scientificHTML(k)}${diff ? ' <span class="diff-dot" title="参数存在差异">差异</span>' : ""}</th>${selected
        .map(
          (c) =>
            `<td>${c.params && Object.hasOwn(c.params, k) ? scientificHTML(parameterValue(c.params[k])) : '<span class="muted">—</span>'}</td>`,
        )
        .join("")}</tr>`;
    })
    .join("");
  const metricRows = analysis.metricOrder
    .map(
      (k) =>
        `<tr class="compare-metric-row"><th>${scientificHTML(k)}</th>${selected
          .map(
            (c) =>
              `<td>${c.metrics && Object.hasOwn(c.metrics, k) ? scientificHTML(parameterValue(c.metrics[k])) : '<span class="muted">—</span>'}</td>`,
          )
          .join("")}</tr>`,
    )
    .join("");

  const renderCols = () => {
    const box = $("compare-media-grid");
    if (!box) return;
    box.innerHTML = selected
      .map((c) => {
        const imgs = c.images || [];
        const idx = imgs.length ? Math.min(activeImgIdx.get(c.id) || 0, imgs.length - 1) : 0;
        const hero = imgs[idx];
        const info = conditionStatusInfo[c.status || "pending"];
        return `<article class="compare-col status-${e(c.status || "pending")}">
          <header class="compare-col-head">
            <div><strong>${scientificHTML(c.name)}</strong>${c.sample ? `<small>${scientificHTML(c.sample)}</small>` : ""}</div>
            <span class="cond-status-pill status-${e(info.cls)}">${info.short}</span>
          </header>
          <div class="compare-col-stage">
            ${hero ? `<button type="button" class="compare-img-btn" data-compare-zoom="${e(c.id)}" data-index="${idx}"><img src="${e(fileURL(hero.path))}" alt="${e(hero.caption || hero.name)}" /></button><div class="compare-img-meta"><span>${scientificHTML(hero.caption || hero.name)}</span><span>${idx + 1}/${imgs.length}</span></div>` : '<div class="compare-no-img">该条件暂无图片</div>'}
          </div>
          ${
            imgs.length > 1
              ? `<div class="cond-thumb-strip">${imgs
                  .map(
                    (img, i) =>
                      `<button type="button" class="cond-thumb ${i === idx ? "active" : ""}" data-compare-thumb="${e(c.id)}" data-index="${i}"><img src="${e(fileURL(img.path))}" alt="${e(img.name)}" /></button>`,
                  )
                  .join("")}</div>`
              : ""
          }
          ${c.note ? `<p class="compare-col-note">${scientificHTML(c.note)}</p>` : ""}
        </article>`;
      })
      .join("");
  };

  openDialog(
    `并排对照 · ${selected.length} 组工艺条件`,
    `<div class="toolbar compare-export-bar"><span class="muted">可将当前对比的 ${selected.length} 组条件直接导出为表格</span><div class="toolbar-group"><button type="button" class="button small" data-compare-export="xlsx">${icon("download")}导出 Excel</button><button type="button" class="button small" data-compare-export="csv">${icon("download")}导出 CSV</button><button type="button" class="button small" data-compare-export="copy-md">${icon("copy")}复制 Markdown</button></div></div>
    <div class="compare-table-wrap"><table class="compare-table"><thead><tr><th>参数 / 指标</th>${selected
      .map(
        (c) =>
          `<th><strong>${scientificHTML(c.name)}</strong>${c.sample ? `<small>${scientificHTML(c.sample)}</small>` : ""}</th>`,
      )
      .join("")}</tr></thead><tbody>${paramRows}${metricRows}</tbody></table></div>
    <div id="compare-media-grid" class="compare-media-grid cols-${selected.length}"></div>`,
    null,
    { wide: true, kicker: "工艺窗口对比" },
  );
  const ac = new AbortController();
  $("editor").classList.add("extra-wide");
  state.dialog.cleanup = () => {
    ac.abort();
    $("editor").classList.remove("extra-wide");
  };
  renderCols();

  $("dialog-content").addEventListener(
    "click",
    async (event) => {
      const expBtn = event.target.closest("[data-compare-export]");
      if (expBtn) {
        const mode = expBtn.dataset.compareExport;
        const ids = selected.map((c) => c.id);
        try {
          if (mode === "copy-md") await exportConditionsTable("md", { condIds: ids, copyOnly: true });
          else await exportConditionsTable(mode, { condIds: ids });
        } catch (error) {
          toast(errorText(error), true);
        }
        return;
      }
      const thumb = event.target.closest("[data-compare-thumb]");
      if (thumb) {
        activeImgIdx.set(thumb.dataset.compareThumb, Number(thumb.dataset.index));
        renderCols();
        return;
      }
      const zoom = event.target.closest("[data-compare-zoom]");
      if (zoom) {
        openConditionLightbox(zoom.dataset.compareZoom, Number(zoom.dataset.index));
      }
    },
    { signal: ac.signal },
  );
}
function openConditionLightbox(condId, imgIndex = 0) {
  let crossMode = false;
  let zoomed = false;
  let curCondId = condId;
  let curIdx = imgIndex;

  const getSlides = () => {
    const all = state.meta?.process_conditions || [];
    if (!crossMode) {
      const c = all.find((item) => item.id === curCondId);
      if (!c) return [];
      return (c.images || []).map((img, idx) => ({ cond: c, img, idx }));
    }
    const slides = [];
    for (const c of all) {
      for (const [idx, img] of (c.images || []).entries()) {
        slides.push({ cond: c, img, idx });
      }
    }
    return slides;
  };

  let slidePos = 0;
  const syncPos = () => {
    const slides = getSlides();
    const found = slides.findIndex(
      (s) => s.cond.id === curCondId && s.idx === curIdx,
    );
    slidePos = found >= 0 ? found : 0;
    return slides;
  };

  const render = () => {
    const slides = syncPos();
    if (!slides.length) {
      closeDialog(true);
      return;
    }
    const current = slides[slidePos];
    curCondId = current.cond.id;
    curIdx = current.idx;
    const c = current.cond;
    const img = current.img;
    const info = conditionStatusInfo[c.status || "pending"];
    const ro = nasReadOnly();

    $("dialog-title").innerHTML = `${scientificHTML(c.name)} <span class="lightbox-counter">${slidePos + 1} / ${slides.length}</span>`;
    $("dialog-content").innerHTML = `<div class="lightbox-shell">
      <div class="lightbox-stage ${zoomed ? "zoomed" : ""}">
        ${slides.length > 1 ? `<button type="button" class="lightbox-nav prev" data-lb="prev" aria-label="上一张">${icon("chevronLeft")}</button>` : ""}
        <img class="lightbox-img" src="${e(fileURL(img.path))}" alt="${e(img.caption || img.name)}" />
        ${slides.length > 1 ? `<button type="button" class="lightbox-nav next" data-lb="next" aria-label="下一张">${icon("chevronRight")}</button>` : ""}
      </div>
      <div class="lightbox-toolbar">
        <div class="toolbar-group">
          <button type="button" class="button small" data-lb="zoom">${icon("zoom")}${zoomed ? "适应窗口" : "放大原图"}</button>
          <button type="button" class="button small ${crossMode ? "primary" : ""}" data-lb="cross">${icon("compare")}${crossMode ? "正在跨条件连播" : "跨条件连播"}</button>
          ${!ro && current.idx > 0 ? `<button type="button" class="button small" data-lb="cover">${icon("star")}设为条件封面</button>` : ""}
          <a class="button small" href="${e(fileURL(img.path, true))}" download>${icon("download")}下载原图</a>
          ${!ro ? `<button type="button" class="button small danger" data-lb="detach">${icon("trash")}移出此条件</button>` : ""}
        </div>
        <span class="muted">快捷键：← / → 切换图片 · Z 缩放</span>
      </div>
      <div class="lightbox-info-panel">
        <div class="lightbox-cond-meta">
          <span class="cond-status-pill status-${e(info.cls)}">${info.short}</span>
          <strong>${scientificHTML(c.name)}</strong>
          ${c.sample ? `<span class="cond-sample">${scientificHTML(c.sample)}</span>` : ""}
          <span class="muted">${e(img.name)}</span>
        </div>
        <div class="cond-params">${Object.entries(c.params || {})
          .map(
            ([k, v]) =>
              `<span class="cond-param-chip varying"><span class="cond-param-k">${scientificHTML(k)}</span><strong class="cond-param-v">${scientificHTML(parameterValue(v))}</strong></span>`,
          )
          .join("")}${Object.entries(c.metrics || {})
          .map(
            ([k, v]) =>
              `<span class="cond-metric-pill"><span>${scientificHTML(k)}</span><b>${scientificHTML(parameterValue(v))}</b></span>`,
          )
          .join("")}</div>
        ${c.note ? `<p class="lightbox-note">${scientificHTML(c.note)}</p>` : ""}
        ${
          ro
            ? img.caption
              ? `<p class="field-hint">图片说明：${scientificHTML(img.caption)}</p>`
              : ""
            : `<div class="lightbox-caption-bar"><input id="lb-caption-input" data-picker-filter type="text" value="${e(img.caption || "")}" placeholder="添加图片说明，例如 500x SEM 边缘形貌…" aria-label="图片说明" /><button type="button" class="button small" data-lb="save-caption">保存说明</button></div>`
        }
      </div>
    </div>`;
  };

  openDialog("查看图片", "", null, { wide: true, kicker: "工艺条件实拍" });
  $("editor").classList.add("extra-wide");

  const step = (delta) => {
    const slides = getSlides();
    if (slides.length <= 1) return;
    const nextPos = (slidePos + delta + slides.length) % slides.length;
    curCondId = slides[nextPos].cond.id;
    curIdx = slides[nextPos].idx;
    zoomed = false;
    render();
  };

  const onKey = (event) => {
    if (!$("editor").open) return;
    if (event.target?.tagName === "INPUT" || event.target?.tagName === "TEXTAREA")
      return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      step(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      step(1);
    } else if (event.key === "z" || event.key === "Z") {
      zoomed = !zoomed;
      render();
    }
  };
  const ac = new AbortController();
  document.addEventListener("keydown", onKey, { signal: ac.signal });
  state.dialog.cleanup = () => {
    ac.abort();
    $("editor").classList.remove("extra-wide");
  };

  $("dialog-content").addEventListener(
    "click",
    async (event) => {
    const btn = event.target.closest("[data-lb]");
    if (!btn) {
      if (event.target.classList.contains("lightbox-img")) {
        zoomed = !zoomed;
        render();
      }
      return;
    }
    const act = btn.dataset.lb;
    const slides = getSlides();
    const current = slides[slidePos];
    if (!current) return;
    try {
      if (act === "prev") step(-1);
      else if (act === "next") step(1);
      else if (act === "zoom") {
        zoomed = !zoomed;
        render();
      } else if (act === "cross") {
        crossMode = !crossMode;
        render();
      } else if (act === "cover") {
        const updated = await runAction("conditions.image", {
          exp_id: state.expId,
          expected_revision: state.meta.revision,
          cond_id: current.cond.id,
          path: current.img.path,
          set_cover: true,
        });
        state.meta = updated;
        curIdx = 0;
        state.condActiveImage.set(current.cond.id, 0);
        refreshConditionsView();
        render();
        toast("已设为该条件封面图");
      } else if (act === "save-caption") {
        const caption = ($("lb-caption-input")?.value || "").trim();
        const updated = await runAction("conditions.image", {
          exp_id: state.expId,
          expected_revision: state.meta.revision,
          cond_id: current.cond.id,
          path: current.img.path,
          caption,
        });
        state.meta = updated;
        refreshConditionsView();
        render();
        toast("图片说明已保存");
      } else if (act === "detach") {
        if (!confirm("从该工艺条件移出这张图片？（磁盘原文件仍保留在「文件资料」中）"))
          return;
        const updated = await runAction("conditions.detach", {
          exp_id: state.expId,
          expected_revision: state.meta.revision,
          cond_id: current.cond.id,
          path: current.img.path,
        });
        state.meta = updated;
        curIdx = Math.max(0, curIdx - 1);
        refreshConditionsView();
        render();
        toast("已从工艺条件移出，原文件保留在文件资料");
      }
    } catch (error) {
      toast(errorText(error), true);
    }
  }, { signal: ac.signal });

  render();
}
async function exportConditionsTable(format, { condIds = null, copyOnly = false } = {}) {
  if (!state.meta || !state.expId) return;
  let targetIds = condIds;
  if (!targetIds) {
    if (state.condCompare.size > 0) {
      targetIds = (state.meta.process_conditions || [])
        .filter((c) => state.condCompare.has(c.id))
        .map((c) => c.id);
    } else {
      const { all, list } = filteredSortedConditions(state.meta);
      if (list.length < all.length) targetIds = list.map((c) => c.id);
    }
  }
  const args = { exp_id: state.expId, format };
  if (targetIds && targetIds.length) args.cond_ids = targetIds;
  const result = await runAction("conditions.export", args);
  if (copyOnly) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(result.markdown || "");
      toast(`已复制 ${result.count} 组工艺条件的 Markdown 表格到剪贴板`);
    } else {
      openDialog(
        "工艺条件 Markdown 表格",
        `<textarea class="sync-pairing-code" rows="12" readonly aria-label="Markdown 表格">${e(result.markdown || "")}</textarea>`,
        null,
        { wide: true, kicker: "复制表格" },
      );
    }
    return;
  }
  const link = document.createElement("a");
  link.href = result.url;
  link.download = result.name;
  document.body.append(link);
  link.click();
  link.remove();
  toast(`已导出 ${result.count} 组工艺条件（${result.name}）`);
}

document.addEventListener("paste", async (event) => {
  if (nasReadOnly()) return;
  const items = [...(event.clipboardData?.items || [])];
  const files = [];
  for (const item of items) {
    if (item.kind === "file") {
      const f = item.getAsFile();
      if (f) {
        const ext = f.type === "image/jpeg" ? ".jpg" : f.type === "image/webp" ? ".webp" : ".png";
        const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
        const named =
          f.name && f.name !== "image.png"
            ? f
            : new File([f], `paste_${stamp}_${files.length + 1}${ext}`, { type: f.type || "image/png" });
        files.push(named);
      }
    }
  }
  if (!files.length) return;
  if ($("editor").open && state.dialog?.onPasteFiles) {
    event.preventDefault();
    state.dialog.onPasteFiles(files);
    toast(`已粘贴 ${files.length} 个文件到当前条件`);
    return;
  }
  if (
    !$("editor").open &&
    state.view === "experiment" &&
    state.tab === "conditions" &&
    state.condPasteTarget
  ) {
    event.preventDefault();
    await quickUploadToCondition(state.condPasteTarget, files);
  }
});
