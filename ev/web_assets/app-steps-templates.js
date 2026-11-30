"use strict";

function parameterRow(key = "", value = "") {
  return `<div class="parameter-row"><input data-scientific data-param-key aria-label="参数名称" placeholder="参数名称，如温度" value="${e(key)}"><input data-scientific data-param-value aria-label="参数值" placeholder="参数值，如 350 °C" value="${e(value)}"><button type="button" class="icon-button" data-action="remove-parameter" aria-label="删除参数">${icon("close")}</button></div>`;
}
function collectParameters(original = {}) {
  const values = Object.create(null);
  document.querySelectorAll("#parameter-rows .parameter-row").forEach((row) => {
    const key = row.querySelector("[data-param-key]").value.trim();
    const value = row.querySelector("[data-param-value]").value;
    if (!key && value) throw new Error("填写了参数值的行还需要填写名称");
    if (key) {
      if (Object.hasOwn(values, key))
        throw new Error(
          "同一组内参数名称重复：" + key + "；重复测量请新增一组测量。",
        );
      values[key] =
        Object.hasOwn(original, key) && String(original[key] ?? "") === value
          ? original[key]
          : value;
    }
  });
  return values;
}
async function saveMeasurements(meta, groups, dialog) {
  await runAction("experiments.update", {
    exp_id: meta.id,
    expected_revision: meta.revision,
    changes: { measurement_groups: groups },
  });
  if (state.dialog === dialog) closeDialog(true);
  toast("仪器与测量记录已保存");
  await renderPage();
}
async function openInstrumentEditor(groupId = "") {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  const groups = structuredClone(meta.measurement_groups || []);
  const group = groups.find((item) => item.id === groupId);
  if (groupId && !group) throw new Error("仪器记录不存在，请刷新后重试");
  openDialog(
    group ? "编辑仪器" : "添加仪器",
    `<div class="form-grid">${field("instrument_name", "仪器名称 / 编号", group?.name || "", { required: true, wide: true, hint: "例如：源表 01、拉曼光谱仪。相同型号的不同仪器可用编号区分。" })}${field("instrument_model", "仪器型号", group?.model || "", { wide: true, hint: "例如：Keithley 2400、Renishaw inVia。" })}</div>`,
    async (form) => {
      const item = {
        id: group?.id || uuid(),
        name: String(form.get("instrument_name")).trim(),
        model: String(form.get("instrument_model") || "").trim(),
        runs: group?.runs || [],
      };
      if (!item.name) throw new Error("请填写仪器名称或编号");
      const next = group
        ? groups.map((value) => (value.id === group.id ? item : value))
        : [...groups, item];
      await saveMeasurements(meta, next, state.dialog);
    },
    { label: "保存仪器", kicker: meta.id },
  );
}
async function openMeasurementEditor(groupId, runId = "", copy = false) {
  const [meta, filesData] = await Promise.all([
    api("experiment?" + query({ exp_id: state.expId })),
    api("files?" + query({ exp_id: state.expId, limit: 500 })),
  ]);
  const groups = structuredClone(meta.measurement_groups || []);
  const group = groups.find((item) => item.id === groupId);
  const previous = group?.runs.find((item) => item.id === runId);
  if (!group || (runId && !previous))
    throw new Error("仪器或测量记录不存在，请刷新后重试");
  const measured =
    previous && !copy ? new Date(previous.measured_at) : new Date();
  const localTime = new Date(
    measured.getTime() - measured.getTimezoneOffset() * 60000,
  )
    .toISOString()
    .slice(0, 16);
  const original = previous?.params || {};
  const existingPaths = new Set(
    previous && !copy ? (previous.files || []).map((f) => f.path) : [],
  );
  const pendingFiles = [];
  const availableFiles = (filesData.items || []).filter((f) => !f.missing);

  openDialog(
    previous && !copy ? "编辑测量" : "记录测量",
    `<p class="prose">${scientificHTML(group.name)} · 型号 ${scientificHTML(group.model || "未记录")}</p>
    <div class="form-grid measurement-form">${field("measurement_name", "测量组名称", previous ? previous.name + (copy ? "（复测）" : "") : `第 ${group.runs.length + 1} 次测量`, { required: true, wide: true, hint: "例如：退火前、退火后、对照组、第二次复测。" })}${field("measurement_time", "测量时间", localTime, { type: "datetime-local", required: true })}${field("measurement_operator", "测量操作人", previous && !copy ? previous.operator : state.session.operator)}</div>
    <div class="form-divider">本次测量参数（可选，参数与结果文件至少填写一项）</div>
    <div id="parameter-rows">${
      Object.entries(original)
        .map(([key, value]) => parameterRow(key, value))
        .join("") || parameterRow()
    }</div>
    <button type="button" class="button small" data-action="add-parameter">${icon("plus")}添加参数</button>
    <div class="form-divider">本次测量结果文件（可选：CSV / TXT / 光谱 / 图片 / PDF 等）</div>
    <div class="toolbar-group measurement-file-actions">
      <button type="button" class="button small" id="m-upload-files-btn">${icon("upload")}上传本地结果文件</button>
      <button type="button" class="button small" id="m-toggle-existing-btn">${icon("folder")}关联本实验已有文件（${availableFiles.length}）</button>
    </div>
    <div id="m-selected-files" class="measurement-selected-files"></div>
    <div id="m-existing-picker" class="measurement-file-picker" hidden>
      <input id="m-existing-filter" type="search" placeholder="搜索本实验文件名或标签…" data-picker-filter>
      <div id="m-existing-list" class="measurement-existing-list"></div>
    </div>`,
    async (form) => {
      const dialog = state.dialog;
      const params = collectParameters(original);
      if (!Object.keys(params).length && !existingPaths.size && !pendingFiles.length)
        throw new Error("请至少填写一项测量参数，或上传 / 关联一个结果文件");
      const name = String(form.get("measurement_name") || "").trim();
      if (!name) throw new Error("请填写测量组名称");
      const uploadIds = [];
      for (const file of pendingFiles) {
        const uploaded = await uploadFile(
          { file, relative: file.name, tagsText: "" },
          meta.id,
          false,
        );
        uploadIds.push(uploaded.id);
      }
      const payload = {
        exp_id: meta.id,
        expected_revision: meta.revision,
        group_id: group.id,
        name,
        measured_at: new Date(String(form.get("measurement_time"))).toISOString(),
        operator: String(form.get("measurement_operator") || "").trim(),
        params,
        existing_paths: [...existingPaths],
        upload_ids: uploadIds,
      };
      if (previous && !copy) payload.run_id = previous.id;
      await runAction("measurements.save_run", payload);
      if (state.dialog === dialog) closeDialog(true);
      toast("仪器与测量记录已保存");
      await renderPage();
    },
    { wide: true, label: "保存测量", kicker: meta.id },
  );

  const controller = new AbortController();
  state.dialog.cleanup = () => controller.abort();

  const renderSelected = () => {
    const chips = [
      ...[...existingPaths].map(
        (rel) =>
          `<span class="measurement-edit-chip">${icon("file")}<span title="${e(rel)}">${e(rel.split("/").pop())}</span><button type="button" class="icon-button" data-m-remove-existing="${e(rel)}" aria-label="移出 ${e(rel)}">${icon("close")}</button></span>`,
      ),
      ...pendingFiles.map(
        (f, idx) =>
          `<span class="measurement-edit-chip pending">${icon("upload")}<span title="${e(f.name)}">${e(f.name)}（待上传 · ${size(f.size)}）</span><button type="button" class="icon-button" data-m-remove-pending="${idx}" aria-label="取消上传 ${e(f.name)}">${icon("close")}</button></span>`,
      ),
    ];
    $("m-selected-files").innerHTML = chips.length
      ? chips.join("")
      : '<p class="field-hint">尚未关联结果文件。可直接上传本地结果文件，或从本实验已有文件中勾选。</p>';
  };

  const renderExisting = () => {
    const q = ($("m-existing-filter")?.value || "").trim().toLowerCase();
    const list = availableFiles.filter(
      (f) =>
        !q ||
        f.relpath.toLowerCase().includes(q) ||
        (f.tags || []).some((t) => t.toLowerCase().includes(q)),
    );
    $("m-existing-list").innerHTML = list.length
      ? list
          .slice(0, 80)
          .map(
            (f) =>
              `<label class="checkbox-label"><input type="checkbox" data-m-existing-check="${e(f.relpath)}" ${existingPaths.has(f.relpath) ? "checked" : ""}><span>${e(f.relpath)} <small class="muted">(${size(f.size)})</small></span></label>`,
          )
          .join("")
      : '<p class="field-hint">没有匹配的已有文件</p>';
  };

  $("m-upload-files-btn").addEventListener(
    "click",
    () => {
      pickLocalFiles((fileList) => {
        for (const f of fileList) pendingFiles.push(f);
        if (state.dialog) state.dialog.dirty = true;
        renderSelected();
      });
    },
    { signal: controller.signal },
  );
  $("m-toggle-existing-btn").addEventListener(
    "click",
    () => {
      const picker = $("m-existing-picker");
      picker.hidden = !picker.hidden;
      if (!picker.hidden) renderExisting();
    },
    { signal: controller.signal },
  );
  $("m-existing-filter").addEventListener("input", renderExisting, {
    signal: controller.signal,
  });
  $("m-existing-list").addEventListener(
    "change",
    (event) => {
      const box = event.target;
      if (!(box instanceof HTMLInputElement) || !box.dataset.mExistingCheck) return;
      if (box.checked) existingPaths.add(box.dataset.mExistingCheck);
      else existingPaths.delete(box.dataset.mExistingCheck);
      if (state.dialog) state.dialog.dirty = true;
      renderSelected();
    },
    { signal: controller.signal },
  );
  $("m-selected-files").addEventListener(
    "click",
    (event) => {
      const btn = event.target.closest("button");
      if (!btn) return;
      if (btn.dataset.mRemoveExisting) {
        existingPaths.delete(btn.dataset.mRemoveExisting);
        if (state.dialog) state.dialog.dirty = true;
        renderSelected();
        if (!$("m-existing-picker").hidden) renderExisting();
      } else if (btn.dataset.mRemovePending !== undefined) {
        pendingFiles.splice(Number(btn.dataset.mRemovePending), 1);
        if (state.dialog) state.dialog.dirty = true;
        renderSelected();
      }
    },
    { signal: controller.signal },
  );
  renderSelected();
}
async function deleteMeasurement(groupId, runId) {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  const groups = structuredClone(meta.measurement_groups || []);
  const group = groups.find((item) => item.id === groupId);
  const run = group?.runs.find((item) => item.id === runId);
  if (!group || !run) throw new Error("仪器或测量记录不存在，请刷新后重试");
  const paramCount = Object.keys(run.params || {}).length;
  if (
    !confirm(
      `确定删除仪器「${group.name}」的测量记录「${run.name}」（共 ${paramCount} 项参数）？此操作不可直接撤销。`,
    )
  )
    return;
  const next = groups.map((value) =>
    value.id === group.id
      ? { ...value, runs: value.runs.filter((item) => item.id !== runId) }
      : value,
  );
  await runAction("experiments.update", {
    exp_id: meta.id,
    expected_revision: meta.revision,
    changes: { measurement_groups: next },
  });
  toast(`已删除测量记录「${run.name}」`);
  await renderPage();
}
async function deleteInstrument(groupId) {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  const groups = structuredClone(meta.measurement_groups || []);
  const group = groups.find((item) => item.id === groupId);
  if (!group) throw new Error("仪器记录不存在，请刷新后重试");
  const runCount = (group.runs || []).length;
  if (
    !confirm(
      `确定删除仪器「${group.name}」${runCount ? `及其全部 ${runCount} 组测量记录` : ""}？此操作不可直接撤销。`,
    )
  )
    return;
  const next = groups.filter((value) => value.id !== groupId);
  await runAction("experiments.update", {
    exp_id: meta.id,
    expected_revision: meta.revision,
    changes: { measurement_groups: next },
  });
  toast(`已删除仪器「${group.name}」`);
  await renderPage();
}
function statusButton(record) {
  return record.archived || record.status === "archived"
    ? ""
    : `<button type="button" class="text-button status-edit" data-action="edit-status" data-id="${e(record.id)}">修改状态</button>`;
}
async function openStatusEditor(expId) {
  const meta = await api("experiment?" + query({ exp_id: expId }));
  if (meta.archived) throw new Error("实验已归档，请先恢复实验再修改状态。");
  openDialog(
    "修改实验状态",
    `<p class="prose">${scientificHTML(meta.title)}</p><div class="form-field status-form"><label for="field-status">实验状态</label><select id="field-status" name="status">${Object.entries(
      statuses,
    )
      .filter(([key]) => key !== "archived")
      .map(
        ([key, label]) =>
          `<option value="${key}" ${meta.status === key ? "selected" : ""}>${label}</option>`,
      )
      .join(
        "",
      )}</select><p class="field-hint">保存后更新实验列表和首页统计，保留实验资料与记录。</p></div>`,
    async (form) => {
      const dialog = state.dialog;
      const status = form.get("status");
      if (status !== meta.status) {
        await runAction("experiments.update", {
          exp_id: meta.id,
          expected_revision: meta.revision,
          changes: { status },
        });
      }
      if (state.dialog === dialog) closeDialog(true);
      toast(`实验状态已保存为「${statuses[status]}」`);
      await renderPage();
    },
    { label: "保存状态", kicker: meta.id },
  );
}
function templateDate() {
  const value = new Date();
  return [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, "0"),
    String(value.getDate()).padStart(2, "0"),
  ].join("-");
}
function templateOptions() {
  return '<label class="checkbox-label wide"><input type="checkbox" name="copy_instruments" checked>保留仪器名称和型号，不带测量记录</label><label class="checkbox-label wide"><input type="checkbox" name="copy_notes">同时复制原实验备注</label>';
}
async function openDuplicateExperiment() {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  openDialog(
    "复制实验",
    `<p class="prose">以 ${scientificHTML(meta.title)} 为模板，创建独立编号的新实验。</p><p class="field-hint">继承基本信息、目的、条件和参数；不复制结果、结论、原始文件、步骤或日志。</p><div class="form-grid">${field("title", "新实验标题", Array.from(meta.title).slice(0, 252).join("") + "（副本）", { wide: true, required: true })}${field("date", "实验日期", templateDate(), { type: "date", required: true })}<div class="form-field"><label for="clone-status">新实验状态</label><select id="clone-status" name="status"><option value="planned">计划中</option><option value="running">进行中</option></select></div>${field("device", "器件 / 样品编号", meta.device)}${field("batch", "工艺批次", meta.batch)}${field("operator", "操作人", state.session.operator || meta.operator)}${field("conditions", "测试条件", meta.conditions, { type: "textarea", wide: true })}${experimentGroupsField(meta.groups)}${templateOptions()}</div><div class="form-divider">新实验参数</div><div id="parameter-rows">${
      Object.entries(meta.params || {})
        .map(([key, value]) => parameterRow(key, value))
        .join("") || parameterRow()
    }</div><button type="button" class="button small" data-action="add-parameter">${icon("plus")}添加参数</button>`,
    async (form) => {
      const dialog = state.dialog;
      const result = await runAction("experiments.duplicate", {
        exp_id: meta.id,
        expected_revision: meta.revision,
        copy_instruments: form.has("copy_instruments"),
        copy_notes: form.has("copy_notes"),
        changes: {
          title: String(form.get("title")).trim(),
          date: form.get("date"),
          status: form.get("status"),
          device: form.get("device"),
          batch: form.get("batch"),
          operator: form.get("operator"),
          conditions: form.get("conditions"),
          groups: tags(form.get("groups")),
          params: collectParameters(meta.params || {}),
        },
      });
      if (state.dialog !== dialog) {
        toast("实验副本已创建，可从任务面板查看结果");
        return;
      }
      closeDialog(true);
      toast("已创建独立实验，原实验保留");
      navigate("experiment", result.id);
    },
    { wide: true, label: "创建副本", kicker: meta.id },
  );
  state.dialog.freezeOnSubmit = true;
}
function parseTemplateTable(text) {
  const delimiter = text.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
  const rows = [];
  let row = [],
    cell = "",
    quoted = false,
    closed = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
        closed = true;
      } else cell += char;
    } else if (char === '"') {
      if (cell || closed)
        throw new Error(
          "表格引号格式不正确，请使用 Excel 复制的表格或标准 CSV。",
        );
      quoted = true;
    } else if (char === delimiter || char === "\n" || char === "\r") {
      row.push(cell);
      cell = "";
      closed = false;
      if (char !== delimiter) {
        if (row.some((value) => value.trim())) rows.push(row);
        row = [];
        if (char === "\r" && text[index + 1] === "\n") index++;
      }
    } else {
      if (closed && char.trim()) throw new Error("引号结束后只能是分隔符。");
      if (!closed) cell += char;
    }
  }
  if (quoted) throw new Error("表格中有未闭合的引号。");
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  if (rows.length < 2)
    throw new Error("请填写首行列名，以及至少一行实验条件。");
  const headers = rows.shift().map((value) => value.trim());
  if (
    headers.some((value) => !value) ||
    new Set(headers).size !== headers.length
  )
    throw new Error("表格列名不能为空或重复。");
  if (rows.some((value) => value.length !== headers.length))
    throw new Error("每行列数须与首行一致；Excel 表格可直接复制粘贴。");
  if (rows.length > 100)
    throw new Error("每次最多生成 100 个实验，请分批处理。");
  const fields = {
    标题: "title",
    实验标题: "title",
    样品: "device",
    样品编号: "device",
    器件: "device",
    条件: "conditions",
    测试条件: "conditions",
    批次: "batch",
    操作人: "operator",
    课题: "project",
    类别: "category",
    目的: "purpose",
    备注: "notes",
    日期: "date",
    状态: "status",
    分组: "groups",
    实验分组: "groups",
  };
  const reserved = new Set([
    "title",
    "device",
    "conditions",
    "batch",
    "operator",
    "project",
    "category",
    "purpose",
    "notes",
    "date",
    "status",
    "groups",
  ]);
  const keys = headers.map(
    (header) =>
      (Object.hasOwn(fields, header) ? fields[header] : null) ||
      (reserved.has(header)
        ? header
        : "params:" + header.replace(/^参数[:：]/, "")),
  );
  if (new Set(keys).size !== keys.length)
    throw new Error("列名对应了同一字段，请删除重复的标题、样品或参数列。");
  return rows.map((cells) => {
    const value = { params: Object.create(null) };
    cells.forEach((cell, index) => {
      cell = cell.trim();
      if (!cell) return;
      const key = keys[index];
      if (key.startsWith("params:")) {
        const name = key.slice(7);
        if (!name || name.length > 128)
          throw new Error("参数名称须为 1–128 字。");
        value.params[name] = cell;
      } else
        value[key] =
          key === "status"
            ? { 计划中: "planned", 进行中: "running" }[cell] || cell
            : key === "groups"
              ? tags(cell)
              : cell;
    });
    return value;
  });
}
function templateTitle(pattern, meta, variant, index) {
  const values = {
    ...meta.params,
    ...variant.params,
    模板标题: meta.title,
    序号: String(index + 1).padStart(2, "0"),
    样品: variant.device ?? meta.device,
    分组: (variant.groups ?? meta.groups ?? []).join("、"),
  };
  return pattern
    .replace(/\{([^{}]+)\}/g, (match, key, offset) => {
      if (Object.hasOwn(values, key)) return String(values[key] ?? "");
      if (offset && ["_", "^"].includes(pattern[offset - 1])) return match;
      throw new Error("标题格式包含未知变量：" + key);
    })
    .trim();
}
function templateAxisRow(name = "", values = "") {
  return `<div class="template-axis-row"><label>变化参数名<input type="text" data-axis-name value="${e(name)}" placeholder="如：退火温度"></label><label>参数取值（每行一个）<textarea data-axis-values rows="3" placeholder="300 °C&#10;350 °C">${e(values)}</textarea></label><button type="button" class="button small" data-action="template-remove-axis">删除变量</button></div>`;
}
function buildTemplateVariants(meta, form) {
  let variants;
  if (form.get("template_mode") === "rows")
    variants = parseTemplateTable(String(form.get("template_rows") || ""));
  else {
    const axes = [...document.querySelectorAll(".template-axis-row")].map(
      (row) => ({
        name: row.querySelector("[data-axis-name]").value.trim(),
        values: row
          .querySelector("[data-axis-values]")
          .value.split(/\r?\n/)
          .map((value) => value.trim())
          .filter(Boolean),
      }),
    );
    if (
      !axes.length ||
      axes.some(
        (axis) => !axis.name || axis.name.length > 128 || !axis.values.length,
      )
    )
      throw new Error("每个变量都需要参数名和至少一个取值。");
    if (new Set(axes.map((axis) => axis.name)).size !== axes.length)
      throw new Error("变化参数名不能重复。");
    const count = axes.reduce((total, axis) => total * axis.values.length, 1);
    if (count > 100)
      throw new Error(
        `这些取值会组合成 ${count} 个实验，每次最多 100 个，请减少取值或分批。`,
      );
    variants = [{ params: Object.create(null) }];
    for (const axis of axes)
      variants = variants.flatMap((variant) =>
        axis.values.map((value) => ({
          params: { ...variant.params, [axis.name]: value },
        })),
      );
  }
  const common = {
    date: form.get("date"),
    status: form.get("status"),
    batch: form.get("batch"),
    groups: tags(form.get("groups")),
    operator: form.get("operator"),
  };
  return variants.map((variant, index) => {
    const result = { ...common, ...variant };
    result.title =
      result.title ||
      templateTitle(String(form.get("template_pattern")), meta, result, index);
    if (!result.title || Array.from(result.title).length > 256)
      throw new Error(`第 ${index + 1} 行的标题需要 1–256 字。`);
    const dateValue = Date.parse(result.date + "T00:00:00Z");
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(result.date) ||
      !Number.isFinite(dateValue) ||
      new Date(dateValue).toISOString().slice(0, 10) !== result.date
    )
      throw new Error(`第 ${index + 1} 行日期无效，请填写 YYYY-MM-DD。`);
    if (!["planned", "running"].includes(result.status))
      throw new Error("新实验状态请选择计划中或进行中。");
    if (
      Object.entries(result.params || {}).some(
        ([key, value]) => key.length > 128 || String(value).length > 2000,
      )
    )
      throw new Error("参数名最多 128 字，参数值最多 2000 字。");
    return result;
  });
}
function showTemplateResults(result) {
  openDialog(
    "实验已批量生成",
    `<p class="prose">已生成 ${result.count} 个独立实验，保存在当前工作空间。源实验保留，可逐项打开开始记录。</p><div class="template-results">${result.items.map((item) => `<article><div><strong>${scientificHTML(item.title)}</strong><small>${e(item.id)} · ${e(item.device || "尚未填写样品")} · ${statuses[item.status]}</small></div>${button("open-template-result", "打开实验", "arrow", `data-id="${e(item.id)}"`)}</article>`).join("")}</div>`,
    null,
    { wide: true, kicker: "模板：" + result.source_id },
  );
}
async function openBatchExperiments() {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  const first = Object.entries(meta.params || {})[0] || ["温度", ""];
  openDialog(
    "按模板批量生成",
    `<p class="prose">模板：${scientificHTML(meta.title)} · ${e(meta.id)}</p><p class="field-hint">继承基本信息、目的、条件与参数；新实验不带结果、测量值、文件、步骤和日志。每次最多 100 个，先预览再生成。</p><div class="form-grid"><div class="form-field wide"><label for="template-mode">生成方式</label><select id="template-mode" name="template_mode"><option value="combinations">组合参数取值</option><option value="rows">每行一个实验（粘贴表格）</option></select></div>${field("template_pattern", "标题格式", "{模板标题} · {序号}", { wide: true, required: true, hint: "支持 {模板标题}、{序号}、{样品}、{分组} 和参数名，如 {退火温度}。表格中有标题的行优先使用该标题。" })}${field("date", "实验日期", templateDate(), { type: "date", required: true })}<div class="form-field"><label for="template-status">新实验状态</label><select id="template-status" name="status"><option value="planned">计划中</option><option value="running">进行中</option></select></div>${field("batch", "本次工艺批次", meta.batch, { hint: "相似的一系列实验可用同一批次，方便检索。" })}${field("operator", "操作人", state.session.operator || meta.operator)}${experimentGroupsField(meta.groups)}${templateOptions()}</div><div id="template-combinations"><div class="form-divider">逐个填写需要改变的参数</div><div id="template-axes">${templateAxisRow(first[0], String(first[1] ?? ""))}</div><button type="button" class="button small" data-action="template-add-axis">${icon("plus")}添加变化参数</button><p class="field-hint">多个变量会生成全部组合，例如 3 个温度 × 2 个时长 = 6 个实验。保持不变的参数直接沿用模板。</p></div><div id="template-rows-section" hidden>${field("template_rows", "条件表格", "标题\t样品\t" + first[0] + "\n", { type: "textarea", wide: true, rows: 7, hint: "可从 Excel 复制或填写 CSV。首行是列名：标题、样品、条件、批次、操作人、日期、状态、分组；其他列作为参数。分组内多个名称用逗号分隔（CSV 单元格须用双引号包住）。空单元格继承模板或上方公共设置。" })}</div><div class="template-preview-actions"><button type="button" class="button" data-action="template-preview">${icon("search")}预览生成结果</button></div><div id="template-preview" class="template-preview" hidden></div>`,
    async (form) => {
      const dialog = state.dialog;
      if (!dialog.templateVariants)
        throw new Error("请先预览当前条件，再确认生成。");
      const result = await runAction("experiments.batch", {
        exp_id: meta.id,
        expected_revision: meta.revision,
        variants: dialog.templateVariants,
        copy_instruments: form.has("copy_instruments"),
        copy_notes: form.has("copy_notes"),
      });
      if (state.dialog !== dialog) {
        toast(`已生成 ${result.count} 个实验，可从任务面板查看结果`);
        return;
      }
      closeDialog(true);
      await renderPage();
      if (!state.dialog) showTemplateResults(result);
    },
    { wide: true, label: "先预览生成结果", kicker: "当前工作空间" },
  );
  const dialog = state.dialog;
  dialog.freezeOnSubmit = true;
  dialog.templateMeta = meta;
  const invalidate = (event) => {
    if (event?.target?.matches("[data-theme-select]")) return;
    dialog.templateVariants = null;
    $("dialog-submit").disabled = true;
    $("dialog-submit").textContent = "先预览生成结果";
    $("template-preview").hidden = true;
  };
  const change = (event) => {
    if (event.target.matches("[data-theme-select]")) return;
    $("template-combinations").hidden =
      $("template-mode").value !== "combinations";
    $("template-rows-section").hidden = $("template-mode").value !== "rows";
    invalidate();
  };
  $("dialog-form").addEventListener("input", invalidate);
  $("dialog-form").addEventListener("change", change);
  dialog.cleanup = () => {
    $("dialog-form").removeEventListener("input", invalidate);
    $("dialog-form").removeEventListener("change", change);
  };
  invalidate();
}
function previewTemplateExperiments() {
  const dialog = state.dialog;
  if (!dialog?.templateMeta) return;
  const variants = buildTemplateVariants(
    dialog.templateMeta,
    new FormData($("dialog-form")),
  );
  const keys = [
    ...new Set(variants.flatMap((value) => Object.keys(value.params || {}))),
  ];
  $("template-preview").innerHTML =
    `<h3>将新建 ${variants.length} 个实验</h3><p class="field-hint">核对标题和变化条件；上方任一设置更改后，需要重新预览。</p><div class="table-wrap"><table><thead><tr><th>序号</th><th>实验标题</th><th>样品</th>${keys.map((key) => `<th>${scientificHTML(key)}</th>`).join("")}<th>测试条件</th><th>实验分组</th></tr></thead><tbody>${variants.map((value, index) => `<tr><td>${index + 1}</td><td>${scientificHTML(value.title)}</td><td>${scientificHTML(value.device ?? dialog.templateMeta.device)}</td>${keys.map((key) => `<td>${scientificHTML(value.params?.[key] ?? dialog.templateMeta.params?.[key] ?? "")}</td>`).join("")}<td>${scientificHTML(value.conditions ?? dialog.templateMeta.conditions)}</td><td>${scientificHTML((value.groups || []).join("、") || "未分组")}</td></tr>`).join("")}</tbody></table></div>`;
  $("template-preview").hidden = false;
  $("template-preview").scrollIntoView({ block: "nearest" });
  dialog.templateVariants = variants;
  $("dialog-submit").disabled = false;
  $("dialog-submit").textContent = `确认生成 ${variants.length} 个实验`;
  $("dialog-error").hidden = true;
}
async function openExperimentEditor(edit = false) {
  const meta = edit
    ? await api("experiment?" + query({ exp_id: state.expId }))
    : {};
  const today = new Date();
  const localDate = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0"),
  ].join("-");
  const html = `<div class="form-grid">${field("title", "实验标题", meta.title, { wide: true, required: true })}${field("date", "实验日期", meta.date || localDate, { type: "date", required: true })}<div class="form-field"><label for="field-status">实验状态</label><select id="field-status" name="status" ${meta.archived ? "disabled" : ""}>${Object.entries(
    statuses,
  )
    .filter(([key]) => key !== "archived" || meta.archived)
    .map(
      ([key, value]) =>
        `<option value="${key}" ${meta.status === key ? "selected" : ""}>${value}</option>`,
    )
    .join(
      "",
    )}</select></div>${field("project", "所属课题", edit ? meta.project || "" : state.session.project)}${field("operator", "操作人", edit ? meta.operator || "" : state.session.operator)}${field("device", "器件 / 样品编号", meta.device)}${field("batch", "工艺批次", meta.batch)}${field("category", "实验类别", meta.category)}${field("tags", "实验标签", (meta.tags || []).join(", "), { hint: "逗号分隔，与文件自己的标签相互独立。" })}${experimentGroupsField(meta.groups)}${field("purpose", "实验目的", meta.purpose, { type: "textarea", wide: true })}${field("conditions", "测试条件", meta.conditions, { type: "textarea", wide: true })}${edit ? field("results", "结果与观察", meta.results, { type: "textarea", wide: true }) + field("conclusion", "结论与下一步", meta.conclusion, { type: "textarea", wide: true }) : ""}${field("notes", "实验备注", meta.notes, { type: "textarea", wide: true })}</div><div class="form-divider">工艺 / 测试参数</div><div id="parameter-rows">${
    Object.entries(meta.params || {})
      .map(([key, value]) => parameterRow(key, value))
      .join("") || parameterRow()
  }</div><button type="button" class="button small" data-action="add-parameter">${icon("plus")}添加参数</button>`;
  openDialog(
    edit ? "编辑实验" : "新建一项实验",
    html,
    async (form) => {
      const values = Object.fromEntries(form);
      values.tags = tags(values.tags);
      values.groups = tags(values.groups);
      values.params = collectParameters(meta.params || {});
      if (values.status === "archived") delete values.status;
      const result = await runAction(
        edit ? "experiments.update" : "experiments.create",
        edit
          ? {
              exp_id: meta.id,
              expected_revision: meta.revision,
              changes: values,
            }
          : values,
      );
      closeDialog(true);
      toast(edit ? "实验记录已保存" : "实验已创建");
      if (edit && state.view === "experiment" && state.expId === result.id) {
        await renderPage();
      } else {
        navigate("experiment", result.id, edit ? state.tab : "conditions");
      }
    },
    {
      wide: true,
      label: edit ? "保存实验" : "创建实验",
      kicker: edit ? meta.id : "NEW EXPERIMENT",
    },
  );
}
function referencesHTML(items = []) {
  if (!items.length) return "";
  return `<div class="record-references" aria-label="引用资料">${items
    .map((item) => {
      const isImg = kind(item.path) === "图片" && !item.missing;
      const displayName =
        item.name || item.path.split("/").pop() || item.path;
      const leading = isImg
        ? `<button type="button" class="reference-thumb" data-action="preview-reference" data-exp="${e(item.exp_id)}" data-path="${e(item.path)}" title="点击放大查看 ${e(displayName)}"><img src="${e(fileURL(item.path, false, item.exp_id))}" alt="${e(displayName)}" loading="lazy"></button>`
        : `<span class="type-icon">${kindIcon(item.path)}</span>`;
      return `<div class="record-reference${isImg ? " has-thumb" : ""}${item.missing ? " missing" : ""}">${leading}<div class="reference-description"><strong class="reference-name" title="${e(displayName)}">${e(displayName)}</strong><small class="reference-source" title="${e((item.experiment_title || item.exp_id) + " · " + item.exp_id)}">来源：${scientificHTML(item.experiment_title || item.exp_id)} · ${e(item.exp_id)}</small><small class="reference-path" title="${e(item.path)}">${e(item.path)}</small><div class="tag-line">${tagHTML(item.current_tags || item.tags)}</div>${item.missing ? '<span class="reference-warning">原文件缺失或不可访问，请核对来源实验。</span>' : item.changed ? '<span class="reference-warning">原文件已更新，请核对当前版本与引用时记录的摘要。</span>' : item.checksum_unknown ? '<span class="reference-warning">此终端尚无文件校验基线，可在编辑主机扫描来源实验后再核对。</span>' : ""}</div><div class="reference-actions">${item.missing ? "" : `<button class="text-button" type="button" data-action="preview-reference" data-exp="${e(item.exp_id)}" data-path="${e(item.path)}">查看</button><a href="${e(fileURL(item.path, true, item.exp_id))}" download>下载</a>`}</div></div>`;
    })
    .join("")}</div>`;
}
function journalHTML(meta) {
  if (!meta.journal_blocks?.length)
    return '<p class="prose empty">还没有日志，可随时追加观察、异常和后续计划。</p>';
  return meta.journal_blocks
    .map((entry) =>
      entry.kind === "entry"
        ? `<article class="journal-entry"><header><small>${e(entry.author || "未署名")} · ${e(date(entry.created_at, true))}</small><button type="button" class="text-button" data-action="note-references" data-id="${e(entry.id)}">修改引用</button></header><p class="prose">${scientificHTML(entry.text)}</p>${referencesHTML(entry.references)}</article>`
        : entry.text.trim() === `# ${meta.id} 实验日志`
          ? ""
          : `<div class="legacy-journal"><span class="field-hint">以前的日志 / 外部记录</span><p class="prose">${scientificHTML(entry.text)}</p></div>`,
    )
    .join("");
}
function referencePayload() {
  return [...(state.dialog?.referencePicker?.selected.values() || [])].map(
    (item) => ({ exp_id: item.exp_id, path: item.path }),
  );
}
function mountReferencePicker(owner, initial = []) {
  const context = {
    active: true,
    owner,
    selected: new Map(
      initial.map((item) => [JSON.stringify([item.exp_id, item.path]), item]),
    ),
    source: owner.id,
    sourceTitle: owner.title,
    sources: new Map([[owner.id, owner.title]]),
    offset: 0,
    generation: 0,
    expGeneration: 0,
  };
  state.dialog.referencePicker = context;
  const priorCleanup = state.dialog.cleanup;
  state.dialog.cleanup = () => {
    context.active = false;
    clearTimeout(context.fileTimer);
    clearTimeout(context.expTimer);
    priorCleanup?.();
  };
  $("reference-picker").innerHTML =
    `<div class="reference-picker-header"><strong>引用库中已有文件</strong><span class="field-hint">支持图片、视频和数据；可切换来源实验，按文件名或标签查找。</span></div><div class="reference-filters"><input id="reference-exp-query" data-picker-filter type="text" aria-label="搜索来源实验" placeholder="查找实验名称、样品或编号"><select id="reference-source" data-picker-filter aria-label="引用来源实验"><option value="${e(owner.id)}">${e(owner.title)} · 当前实验</option></select><input id="reference-file-query" data-picker-filter type="text" aria-label="搜索引用文件" placeholder="按文件名或标签查找"></div><div id="reference-selected" class="reference-selected"></div><div id="reference-catalog" class="reference-catalog" aria-live="polite">正在读取资料库…</div><div class="reference-pagination"><span id="reference-total"></span><button type="button" id="reference-previous" class="button small">上一页</button><button type="button" id="reference-next" class="button small">下一页</button></div>`;
  const changed = () => {
    if (state.dialog) state.dialog.dirty = true;
    renderSelected();
  };
  function renderSelected() {
    if (!context.active) return;
    const items = [...context.selected.values()];
    $("reference-selected").innerHTML =
      `<strong>已引用 ${items.length} / 100 个文件</strong>${items.length ? items.map((item, index) => {
        const displayName = item.name || item.path.split("/").pop() || item.path;
        const isImg = kind(item.path) === "图片" && !item.missing;
        return `<div class="selected-reference">${isImg ? `<img class="reference-picker-thumb" src="${e(fileURL(item.path, false, item.exp_id))}" alt="" loading="lazy">` : ""}<div><span class="selected-reference-name" title="${e(displayName)}">${e(displayName)}</span><small title="${e(item.path)}">${scientificHTML(item.experiment_title || item.exp_id)} · ${e(item.exp_id)}${item.missing ? " · 文件缺失" : ""}</small></div><button class="text-button" type="button" data-remove-reference="${index}" aria-label="移除引用 ${e(displayName)}">移除</button></div>`;
      }).join("") : '<p class="field-hint">勾选下方文件添加引用；不会复制或移动原文件。</p>'}`;
    $("reference-selected")
      .querySelectorAll("[data-remove-reference]")
      .forEach((button) =>
        button.addEventListener("click", () => {
          const item = items[Number(button.dataset.removeReference)];
          context.selected.delete(JSON.stringify([item.exp_id, item.path]));
          changed();
          $("reference-catalog")
            .querySelectorAll("[data-reference-key]")
            .forEach(
              (input) =>
                (input.checked = context.selected.has(
                  input.dataset.referenceKey,
                )),
            );
        }),
      );
  }
  async function loadFiles() {
    if (!context.active) return;
    const generation = ++context.generation,
      source = context.source,
      sourceTitle = context.sourceTitle;
    const keyword = $("reference-file-query").value;
    $("reference-catalog").textContent = "正在读取资料库…";
    try {
      const data = await api(
        "files?" +
          query({
            exp_id: source,
            q: keyword,
            offset: context.offset,
            limit: 50,
          }),
      );
      if (!context.active || generation !== context.generation) return;
      $("reference-total").textContent =
        `共 ${data.total} 项 · 第 ${Math.floor(context.offset / 50) + 1} 页`;
      $("reference-previous").disabled = !context.offset;
      $("reference-next").disabled = !data.has_more;
      $("reference-catalog").innerHTML =
        data.items
          .map((file, index) => {
            const identity = JSON.stringify([source, file.relpath]);
            const baseName = file.relpath.split("/").pop() || file.relpath;
            const isImg = kind(file.relpath) === "图片" && !file.missing;
            return `<div class="reference-library-row"><label><input type="checkbox" data-reference-index="${index}" data-reference-key="${e(identity)}" ${context.selected.has(identity) ? "checked" : ""} ${file.missing ? "disabled" : ""}>${isImg ? `<img class="reference-picker-thumb" src="${e(fileURL(file.relpath, false, source))}" alt="" loading="lazy">` : ""}<span><strong title="${e(baseName)}">${e(baseName)}</strong><small title="${e(file.relpath)}">${e(file.relpath)} · ${size(file.size)}${file.missing ? " · 文件缺失" : ""}</small><span class="tag-line">${tagHTML(file.tags)}</span></span></label>${file.missing ? "" : `<a class="text-button" target="_blank" rel="noopener noreferrer" href="${e(fileURL(file.relpath, false, source))}">打开原文件 ↗</a>`}</div>`;
          })
          .join("") ||
        '<p class="field-hint">没有匹配的资料，请调整实验或筛选条件；新资料可先导入文件库。</p>';
      $("reference-catalog")
        .querySelectorAll("[data-reference-index]")
        .forEach((input) =>
          input.addEventListener("change", () => {
            const file = data.items[Number(input.dataset.referenceIndex)];
            if (
              input.checked &&
              !context.selected.has(input.dataset.referenceKey) &&
              context.selected.size >= 100
            ) {
              input.checked = false;
              toast("每条记录最多引用 100 个文件", true);
              return;
            }
            if (input.checked)
              context.selected.set(input.dataset.referenceKey, {
                exp_id: source,
                path: file.relpath,
                name: file.relpath.split("/").pop(),
                experiment_title: sourceTitle,
                tags: file.tags,
              });
            else context.selected.delete(input.dataset.referenceKey);
            changed();
          }),
        );
    } catch (error) {
      if (context.active && generation === context.generation) {
        $("reference-catalog").innerHTML =
          `<p class="reference-warning">${e(errorText(error))}</p><button class="button small" type="button" id="reference-retry">重新读取</button>`;
        $("reference-retry").addEventListener("click", loadFiles);
      }
    }
  }
  async function loadExperiments() {
    const generation = ++context.expGeneration;
    try {
      const data = await api(
        "experiments?" +
          query({ q: $("reference-exp-query").value, limit: 50, archived: 1 }),
      );
      if (!context.active || generation !== context.expGeneration) return;
      if (!data.items.some((item) => item.id === context.source))
        data.items.unshift({ id: context.source, title: context.sourceTitle });
      data.items.forEach((item) => context.sources.set(item.id, item.title));
      $("reference-source").innerHTML = data.items
        .map(
          (item) =>
            `<option value="${e(item.id)}" ${item.id === context.source ? "selected" : ""}>${e(item.title)} · ${e(item.id)}${item.id === owner.id ? " · 当前实验" : ""}</option>`,
        )
        .join("");
    } catch (error) {
      if (context.active) toast(errorText(error), true);
    }
  }
  $("reference-source").addEventListener("change", (event) => {
    context.source = event.target.value;
    context.sourceTitle = context.sources.get(context.source) || context.source;
    context.offset = 0;
    loadFiles();
  });
  $("reference-file-query").addEventListener("input", () => {
    clearTimeout(context.fileTimer);
    context.fileTimer = setTimeout(() => {
      context.offset = 0;
      loadFiles();
    }, 250);
  });
  $("reference-exp-query").addEventListener("input", () => {
    clearTimeout(context.expTimer);
    context.expTimer = setTimeout(loadExperiments, 250);
  });
  $("reference-previous").addEventListener("click", () => {
    context.offset = Math.max(0, context.offset - 50);
    loadFiles();
  });
  $("reference-next").addEventListener("click", () => {
    context.offset += 50;
    loadFiles();
  });
  renderSelected();
  Promise.allSettled([loadExperiments(), loadFiles()]);
}
async function openNoteReferences(noteId) {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  const entry = meta.journal_blocks.find(
    (item) => item.kind === "entry" && item.id === noteId,
  );
  if (!entry) throw new Error("日志已变化，请刷新后核对原始记录");
  openDialog(
    "修改日志引用",
    `<p class="prose">${scientificHTML(entry.text)}</p><div id="reference-picker"></div>`,
    async () => {
      await runAction("notes.references", {
        exp_id: meta.id,
        note_id: noteId,
        references: referencePayload(),
        expected_revision: meta.revision,
      });
      closeDialog(true);
      toast("日志引用已保存");
      await renderPage();
    },
    { wide: true, label: "保存引用", kicker: meta.title },
  );
  mountReferencePicker(meta, entry.references);
}

async function openStepEditor(number) {
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  const step = number
    ? (meta.steps || []).find((item) => item.number === number)
    : null;
  openDialog(
    step ? "修改实验步骤" : "记录实验步骤",
    `<div class="form-grid">${field("title", "步骤标题", step?.title, { wide: true })}${field("text", "操作、条件与观察", step?.text, { type: "textarea", wide: true, rows: 6 })}<div class="form-field wide"><label for="step-files">添加过程图片</label><input id="step-files" type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/tiff"><p class="field-hint">可添加 PNG / JPEG / GIF / WebP / BMP / TIFF。HEIC 原片可从文件资料导入；浏览器显示能力取决于设备。</p></div>${field("attachment_tags", "新增图片的文件标签", "", { wide: true, hint: "逗号分隔，标签会保存到步骤图片副本。" })}</div>${step?.images?.length ? `<div class="form-divider">已有 ${step.images.length} 张图片</div><label class="checkbox-label"><input type="checkbox" name="clear_images">解除已有图片关联（原有文件保留）</label>` : ""}<div id="reference-picker"></div>`,
    async (form) => {
      const title = String(form.get("title") || ""),
        text = String(form.get("text") || "");
      const selected = referencePayload();
      const attachments = Array.from($("step-files").files);
      if (
        !text.trim() &&
        !selected.length &&
        !attachments.length &&
        (!step?.images?.length || form.has("clear_images"))
      )
        throw new Error("请填写步骤正文、添加图片或引用库中资料");
      const uploadIds = [];
      for (const f of attachments) {
        const entry = {
          file: f,
          relative: f.name,
          tagsText: String(form.get("attachment_tags") || ""),
          state: "",
          key: uuid(),
        };
        const uploaded = await uploadFile(entry, meta.id, false);
        uploadIds.push(uploaded.id);
      }
      const args = {
        exp_id: meta.id,
        title,
        text,
        references: selected,
        upload_ids: uploadIds,
        expected_revision: meta.revision,
      };
      if (step) {
        args.number = step.number;
        args.clear_images = form.has("clear_images");
      }
      await runAction(step ? "steps.update" : "steps.add", args);
      closeDialog(true);
      toast("步骤、图片与引用已保存");
      navigate("experiment", meta.id, "steps");
    },
    { wide: true, label: step ? "保存步骤" : "记录步骤", kicker: meta.title },
  );
  mountReferencePicker(meta, step?.references || []);
}
async function openNote() {
  const expId = state.expId;
  const meta = await api("experiment?" + query({ exp_id: expId }));
  openDialog(
    "追加一条实验日志",
    `<div class="form-grid">${field("text", "观察、异常或后续计划", "", { type: "textarea", wide: true, rows: 7 })}${field("author", "操作人", state.session.operator, { wide: true })}</div><p class="field-hint">保存后追加时间戳，不会覆盖之前的日志。</p><div id="reference-picker"></div>`,
    async (form) => {
      if (!String(form.get("text")).trim()) throw new Error("请先填写日志内容");
      await runAction("notes.add", {
        exp_id: expId,
        text: String(form.get("text")),
        author: String(form.get("author")),
        references: referencePayload(),
        expected_revision: meta.revision,
      });
      closeDialog(true);
      toast("日志已追加");
      navigate("experiment", expId, "steps");
    },
    { label: "保存日志", wide: true },
  );
  mountReferencePicker(meta);
}
