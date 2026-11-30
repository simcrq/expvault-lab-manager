"use strict";

async function backupsPage() {
  const [data, records] = await Promise.all([
    api("backups"),
    api("experiments?limit=200"),
  ]);
  const wsList = (data.workspaces || []).filter((w) => w.available);
  const allIds = wsList.map((w) => w.id);
  const currentWsId = data.current_workspace_id || "default";
  if (!state.backupSelectedWorkspaces) {
    state.backupSelectedWorkspaces = new Set(allIds);
  } else {
    // Keep only valid available IDs; if empty fallback to all
    const valid = new Set(allIds);
    state.backupSelectedWorkspaces = new Set(
      [...state.backupSelectedWorkspaces].filter((id) => valid.has(id)),
    );
    if (!state.backupSelectedWorkspaces.size) {
      state.backupSelectedWorkspaces = new Set(allIds);
    }
  }
  const isCustom = state.backupScopeMode === "custom";
  const selectedCount = isCustom ? state.backupSelectedWorkspaces.size : wsList.length;
  const isFull = !isCustom || selectedCount === wsList.length;
  const primaryLabel = isFull
    ? "创建全库备份"
    : `备份所选空间 (${selectedCount})`;

  const wsCheckboxes = wsList
    .map((w) => {
      const checked = !isCustom || state.backupSelectedWorkspaces.has(w.id);
      return `<label class="backup-ws-check-chip ${checked ? "checked" : ""}"><input type="checkbox" data-backup-ws="${e(w.id)}" ${checked ? "checked" : ""}><span>${scientificHTML(w.name)}${w.id === currentWsId ? "（当前）" : ""}</span></label>`;
    })
    .join("");

  return (
    pageHeading(
      "BACKUPS & INTEGRITY",
      "为实验数据，多留一份保障。",
      "支持全库备份或自选工作空间备份，随时从备份快照恢复，并校验原始文件完整性。",
      button("export-html", "导出 HTML 看板", "export") +
        button("export-xlsx", "导出台账", "download") +
        (state.session.local_controls
          ? button("restore-wizard", "从备份恢复", "refresh", "", true)
          : ""),
    ) +
    `<section class="panel backup-scope-panel" data-total-ws="${wsList.length}" data-current-ws="${e(currentWsId)}">
      <header class="panel-header">
        <div>
          <h2>备份范围选择</h2>
          <p class="field-hint">可一键备份整个实验库，或自由勾选需要备份的工作空间；同一目标盘采用内容去重，不会删除旧快照。</p>
        </div>
        <span id="backup-scope-badge" class="badge done">${isFull ? `全库 · 全部 ${wsList.length} 个工作空间` : `自选 · 已选 ${selectedCount} / ${wsList.length} 个`}</span>
      </header>
      <div class="panel-body">
        <div class="backup-scope-modes" role="radiogroup" aria-label="备份范围模式">
          <label class="backup-mode-pill ${!isCustom ? "active" : ""}">
            <input type="radio" name="backup_scope_mode" value="all" ${!isCustom ? "checked" : ""}>
            <span>全库备份（全部 ${wsList.length} 个工作空间）</span>
          </label>
          <label class="backup-mode-pill ${isCustom ? "active" : ""}">
            <input type="radio" name="backup_scope_mode" value="custom" ${isCustom ? "checked" : ""}>
            <span>自选工作空间备份</span>
          </label>
          <div class="toolbar-group backup-scope-shortcuts">
            <button type="button" class="text-button" data-action="backup-scope-all">全选工作空间</button>
            <button type="button" class="text-button" data-action="backup-scope-current">仅选当前空间</button>
          </div>
        </div>
        <div id="backup-ws-picker" class="backup-ws-list">${wsCheckboxes || '<span class="muted">默认工作空间</span>'}</div>
      </div>
    </section>
    <div class="backup-grid">${data.targets.map((target) => `<article class="backup-target"><h3>${icon("shield")}${e(target.name)}</h3><p>${e(target.path)}</p><div class="target-footer"><div class="toolbar-group"><span class="badge ${target.enabled && target.available ? "done" : "planned"}">${!target.enabled ? "未启用" : target.available ? "可用" : "未连接"}</span>${target.has_snapshots ? `<span class="muted">${target.snapshot_count || 1} 份快照</span>` : ""}</div><div class="toolbar-group">${state.session.local_controls ? button("backup-browse", "查看快照", "folder", `data-target="${e(target.name)}" ${target.has_snapshots ? "" : "disabled"}`) : ""}${state.session.local_controls ? button("backup-restore-target", "恢复", "refresh", `data-target="${e(target.name)}" ${target.has_snapshots ? "" : "disabled"}`) : ""}<button class="button small primary" data-action="backup" data-backup-run data-target="${e(target.name)}" ${!target.enabled || !target.available || nasReadOnly() || selectedCount === 0 ? "disabled" : ""}>${icon("plus")}<span data-backup-btn-label>${e(primaryLabel)}</span></button></div></div></article>`).join("") || '<section class="panel">' + empty("还没有配置备份目标", "在实验库 config.json 中设置 backup.targets 后，可在此创建快照。") + "</section>"}</div>
    <section class="panel"><header class="panel-header"><h2>实验完整性检查</h2>${icon("shield")}</header><div class="panel-body"><p class="prose">逐文件重新计算 SHA256，检查当前工作空间的实验文件改动、丢失和未登记资料。</p><div class="choice-card"><select id="verify-experiment" aria-label="选择待校验实验">${records.items.map((r) => `<option value="${e(r.id)}">${e(r.id + " · " + r.title)}</option>`).join("")}</select><button class="button primary" data-action="verify-selected" ${!records.items.length ? "disabled" : ""}>开始校验</button></div></div></section>
    <section class="panel backup-history"><header class="panel-header"><h2>最近的备份</h2><span class="muted">最多 100 条记录</span></header>${data.history.length ? `<div class="table-wrap"><table><thead><tr><th>创建时间</th><th>备份目标</th><th>快照编号</th><th>文件 / 数据量</th><th>结果</th>${state.session.local_controls ? "<th>操作</th>" : ""}</tr></thead><tbody>${data.history.map((item) => `<tr><td>${e(date(item.ts, true))}</td><td>${e(item.target)}</td><td class="mono">${e(item.snapshot)}</td><td>${item.files || 0} 个<span class="cell-subtitle">${size(item.bytes_total)}</span></td><td><span class="badge ${item.ok ? "done" : "aborted"}">${item.ok ? "已完成" : "部分失败"}</span></td>${state.session.local_controls ? `<td><button type="button" class="text-button" data-action="restore-from-history" data-target="${e(item.target)}" data-snapshot="${e(item.snapshot)}">从此快照恢复</button></td>` : ""}</tr>`).join("")}</tbody></table></div>` : empty("给实验库创建第一份备份", "选择上方可用目标与工作空间范围，保存快照。")}</section>`
  );
}

function syncBackupScopeUI() {
  const panel = document.querySelector(".backup-scope-panel");
  if (!panel) return;
  const boxes = [...panel.querySelectorAll("[data-backup-ws]")];
  const total = boxes.length;
  const isCustom = state.backupScopeMode === "custom";
  panel.querySelectorAll('input[name="backup_scope_mode"]').forEach((r) => {
    r.checked = r.value === state.backupScopeMode;
    r.closest(".backup-mode-pill")?.classList.toggle("active", r.checked);
  });
  if (!isCustom) {
    state.backupSelectedWorkspaces = new Set(boxes.map((b) => b.dataset.backupWs));
  }
  boxes.forEach((box) => {
    const checked = !isCustom || state.backupSelectedWorkspaces.has(box.dataset.backupWs);
    box.checked = checked;
    box.closest(".backup-ws-check-chip")?.classList.toggle("checked", checked);
  });
  const count = isCustom ? state.backupSelectedWorkspaces.size : total;
  const isFull = !isCustom || count === total;
  const badgeEl = $("backup-scope-badge");
  if (badgeEl) {
    badgeEl.textContent = isFull
      ? `全库 · 全部 ${total} 个工作空间`
      : count > 0
        ? `自选 · 已选 ${count} / ${total} 个`
        : "请至少选择 1 个工作空间";
    badgeEl.className = `badge ${count > 0 ? "done" : "aborted"}`;
  }
  const label = isFull ? "创建全库备份" : `备份所选空间 (${count})`;
  document.querySelectorAll("[data-backup-btn-label]").forEach((el) => {
    el.textContent = label;
  });
  document.querySelectorAll("[data-backup-run]").forEach((btn) => {
    const baseUnavailable = btn.closest(".backup-target")?.querySelector(".badge.planned");
    btn.disabled = !!baseUnavailable || nasReadOnly() || count === 0;
  });
}

function openBackupDirectory() {
  openDialog(
    "打开已有备份",
    field("backup_directory", "备份目录", "", {
      required: true,
      hint: "填写含有 expvault-target.json、snapshots 和 objects 的目录绝对路径。",
    }),
    (form) => openBackupSnapshots({ directory: String(form.get("backup_directory")).trim() }),
    { label: "查看快照", kicker: "备份与校验" },
  );
}

async function openRestoreWizard(preset = {}) {
  const backups = await api("backups");
  const targetsWithSnaps = (backups.targets || []).filter((t) => t.has_snapshots);
  const initialSource =
    preset.directory
      ? "__custom__"
      : preset.target && targetsWithSnaps.some((t) => t.name === preset.target)
        ? preset.target
        : targetsWithSnaps[0]?.name || "__custom__";
  const ro = nasReadOnly();

  openDialog(
    "从备份中恢复",
    `<p class="prose">选择备份来源与快照，可将已删除的实验、工作空间或历史文件安全恢复回当前实验库，或导出为独立离线副本。</p>
    <div class="form-grid">
      <div class="form-field wide">
        <label for="rw-source">备份来源</label>
        <select id="rw-source" name="rw_source" data-picker-filter>
          ${targetsWithSnaps.map((t) => `<option value="${e(t.name)}" ${initialSource === t.name ? "selected" : ""}>${e(t.name)} · ${e(t.path)}（${t.snapshot_count || 1} 份快照）</option>`).join("")}
          <option value="__custom__" ${initialSource === "__custom__" ? "selected" : ""}>手动填写其他备份目录路径…</option>
        </select>
      </div>
      <div id="rw-custom-wrap" class="form-field wide" ${initialSource === "__custom__" ? "" : "hidden"}>
        <label for="rw-directory">备份目录绝对路径</label>
        <div class="choice-card">
          <input id="rw-directory" name="rw_directory" value="${e(preset.directory || "")}" placeholder="填写包含 expvault-target.json 与 snapshots 的目录路径" data-picker-filter>
          <button type="button" class="button small" id="rw-load-dir">读取快照</button>
        </div>
      </div>
      <div class="form-field wide">
        <label for="rw-snapshot">选择快照</label>
        <select id="rw-snapshot" name="rw_snapshot" data-picker-filter><option value="">正在读取快照列表…</option></select>
        <p class="field-hint" id="rw-snapshot-hint" role="status"></p>
      </div>
      <div class="form-field" id="rw-ws-wrap" hidden>
        <label for="rw-workspace">工作空间范围（可选）</label>
        <select id="rw-workspace" name="rw_workspace" data-picker-filter><option value="">全部工作空间</option></select>
      </div>
      <div class="form-field">
        <label for="rw-contains">按实验编号或文件名筛选（可选）</label>
        <input id="rw-contains" name="rw_contains" value="${e(preset.contains || "")}" placeholder="留空恢复快照全部内容，如 E20261130-001" data-picker-filter>
      </div>
      <div class="form-field wide">
        <label>恢复方式</label>
        <div class="restore-mode-grid">
          <label class="restore-mode-card">
            <input type="radio" name="rw_mode" value="merge" ${!ro ? "checked" : "disabled"}>
            <div>
              <strong>恢复到当前实验库 · 仅补回缺失（推荐）</strong>
              <small>补回已删除的实验、工作空间或丢失的文件，绝不覆盖现有文件，完成后自动重建索引。</small>
            </div>
          </label>
          <label class="restore-mode-card danger-option">
            <input type="radio" name="rw_mode" value="overwrite" ${ro ? "disabled" : ""}>
            <div>
              <strong>恢复到当前实验库 · 覆盖回滚</strong>
              <small>用所选快照覆盖当前已有文件并补回缺失文件，执行前会显示清单并需输入 RESTORE 确认。</small>
            </div>
          </label>
          <label class="restore-mode-card">
            <input type="radio" name="rw_mode" value="new_dir" ${ro ? "checked" : ""}>
            <div>
              <strong>恢复到独立新目录（离线副本）</strong>
              <small>将快照完整恢复到新的空目录，不影响当前实验库，完成后可直接打开浏览。</small>
            </div>
          </label>
        </div>
      </div>
      <div id="rw-dest-wrap" class="form-field wide" ${ro ? "" : "hidden"}>
        <label for="rw-destination">新目录绝对路径</label>
        <input id="rw-destination" name="rw_destination" value="" placeholder="填写新目录或空目录的绝对路径" data-picker-filter>
      </div>
    </div>`,
    async (form) => {
      const dialog = state.dialog;
      const srcVal = String(form.get("rw_source") || "__custom__");
      const snapshot = String(form.get("rw_snapshot") || "").trim();
      if (!snapshot) throw new Error("请先选择一个可读取的备份快照");
      const sourceObj =
        srcVal === "__custom__"
          ? { directory: String(form.get("rw_directory") || "").trim() }
          : { target: srcVal };
      if (srcVal === "__custom__" && !sourceObj.directory)
        throw new Error("请填写备份目录的绝对路径");
      const contains = String(form.get("rw_contains") || "").trim();
      const workspaceId = String(form.get("rw_workspace") || "").trim();
      const mode = String(form.get("rw_mode") || "merge");
      const baseArgs = { ...sourceObj, snapshot };
      if (contains) baseArgs.contains = contains;
      if (workspaceId) baseArgs.workspace_id = workspaceId;

      if (mode === "new_dir") {
        const destination = String(form.get("rw_destination") || "").trim();
        if (!destination) throw new Error("请填写恢复目标新目录的绝对路径");
        const args = { ...baseArgs, destination };
        const preview = await api("backup/preview", { method: "POST", body: JSON.stringify(args) });
        if (state.dialog !== dialog) return;
        if (!preview.files) throw new Error("没有匹配的文件可恢复");
        if (preview.missing_count)
          throw new Error(`备份缺少 ${preview.missing_count} 个完整文件，包括 ${preview.missing.slice(0, 3).join("、")}。`);
        openDialog(
          "确认恢复到新目录",
          `<p class="prose">将校验并恢复 ${preview.files} 个文件，共 ${size(preview.bytes)}。</p><p class="backup-path">${e(preview.destination)}</p>`,
          async () => {
            closeDialog(true);
            $("task-panel").hidden = false;
            const result = await runAction("backup.restore", { ...args, destination: preview.destination });
            if (result.cancelled) return;
            if (!state.dialog) showBackupRestore(result);
            else toast("备份恢复完成，可在任务列表查看结果。");
          },
          { label: "恢复到新目录", kicker: "备份与校验" },
        );
        return;
      }

      const args = { ...baseArgs, mode };
      const preview = await api("backup/restore-preview", { method: "POST", body: JSON.stringify(args) });
      if (state.dialog !== dialog) return;
      if (preview.missing_count)
        throw new Error(`备份缺少 ${preview.missing_count} 个完整文件，无法恢复：${preview.missing.slice(0, 3).join("、")}`);
      if (!preview.to_create && !preview.to_overwrite)
        throw new Error(`所选范围内的 ${preview.total_matched} 个文件均已存在且一致，无需恢复。`);

      const isOverwrite = mode === "overwrite";
      const wsTags = (preview.workspaces || []).map((w) => `<span class="backup-ws-chip">${e(w.name)}</span>`).join("");
      openDialog(
        isOverwrite ? "确认覆盖恢复到当前实验库" : "确认补回缺失文件到当前实验库",
        `<div class="alert ${isOverwrite ? "warning" : "success"}">${
          isOverwrite
            ? `警告：覆盖恢复将用快照 ${e(preview.snapshot)} 的内容覆盖当前实验库中的 ${preview.to_overwrite} 个已修改文件，并补回 ${preview.to_create} 个缺失文件。`
            : `安全模式：将从快照 ${e(preview.snapshot)} 补回 ${preview.to_create} 个缺失文件，跳过 ${preview.to_skip} 个已存在文件，不会覆盖现有数据。`
        }</div>
        <div class="verify-grid">
          <div><strong>${preview.to_create}</strong><small>新增 / 补回文件</small></div>
          <div><strong>${preview.to_overwrite}</strong><small>覆盖已有文件</small></div>
          <div><strong>${preview.to_skip}</strong><small>跳过已存在/相同</small></div>
          <div><strong>${size(preview.bytes_to_write)}</strong><small>预计写入数据量</small></div>
        </div>
        ${wsTags ? `<div class="backup-ws-list">${wsTags}</div>` : ""}
        ${preview.sample_create?.length ? `<h3 class="section-title">待补回文件示例</h3><ul class="result-list">${preview.sample_create.map((p) => `<li>${e(p)}</li>`).join("")}</ul>` : ""}
        ${preview.sample_overwrite?.length ? `<h3 class="section-title">待覆盖文件示例</h3><ul class="result-list">${preview.sample_overwrite.map((p) => `<li>${e(p)}</li>`).join("")}</ul>` : ""}
        ${isOverwrite ? field("restore_confirm", "输入 RESTORE 确认覆盖恢复", "", { required: true }) : ""}`,
        async (confirmForm) => {
          const submitArgs = { ...args };
          if (isOverwrite) {
            if (confirmForm.get("restore_confirm") !== "RESTORE")
              throw new Error("请输入大写 RESTORE 确认覆盖恢复");
            submitArgs.confirmation = "RESTORE";
          }
          closeDialog(true);
          $("task-panel").hidden = false;
          const result = await runAction("backup.restore_inplace", submitArgs);
          if (result.cancelled) return;
          showBackupRestoreInplace(result);
          await renderPage();
        },
        { wide: true, label: isOverwrite ? "确认覆盖恢复" : "开始恢复", kicker: "从备份中恢复" },
      );
      if (isOverwrite) $("dialog-submit").classList.add("danger");
    },
    { wide: true, label: "下一步：预览恢复内容", kicker: "从备份中恢复" },
  );

  const dialog = state.dialog;
  const controller = new AbortController();
  dialog.cleanup = () => controller.abort();
  let loadedSnapshots = [];

  const updateWorkspaceDropdown = () => {
    const snapId = $("rw-snapshot").value;
    const item = loadedSnapshots.find((s) => s.id === snapId);
    const wrap = $("rw-ws-wrap");
    const wsSel = $("rw-workspace");
    if (item && item.scope === "vault" && item.workspaces?.length) {
      wrap.hidden = false;
      wsSel.innerHTML =
        `<option value="">全部工作空间（${item.workspaces.length} 个）</option>` +
        item.workspaces.map((w) => `<option value="${e(w.id)}">${e(w.name)}</option>`).join("");
    } else {
      wrap.hidden = true;
      wsSel.innerHTML = '<option value="">全部</option>';
    }
    if (snapId && !$("rw-destination").value.trim()) {
      const parent = (backups.vault_root || "").replace(/[\\/][^\\/]+$/, "");
      if (parent) $("rw-destination").value = parent + (parent.includes("\\") ? "\\" : "/") + "恢复-" + snapId;
    }
  };

  const loadSnapshots = async () => {
    const srcVal = $("rw-source").value;
    const select = $("rw-snapshot");
    const hint = $("rw-snapshot-hint");
    let sourceObj;
    if (srcVal === "__custom__") {
      const dir = $("rw-directory").value.trim();
      if (!dir) {
        select.innerHTML = '<option value="">请先填写备份目录并点击「读取快照」</option>';
        hint.textContent = "";
        return;
      }
      sourceObj = { directory: dir };
    } else {
      sourceObj = { target: srcVal };
    }
    select.innerHTML = '<option value="">正在读取快照…</option>';
    hint.textContent = "";
    try {
      const data = await api("backup/snapshots?" + query(sourceObj), { signal: controller.signal });
      if (state.dialog !== dialog) return;
      loadedSnapshots = data.items || [];
      if (!loadedSnapshots.length) {
        select.innerHTML = '<option value="">该目录还没有快照</option>';
        hint.textContent = data.directory;
        return;
      }
      const wanted =
        preset.snapshot && loadedSnapshots.some((s) => s.id === preset.snapshot)
          ? preset.snapshot
          : data.latest || loadedSnapshots[0].id;
      select.innerHTML = loadedSnapshots
        .map((item) => {
          const scopeTag =
            item.scope === "vault"
              ? `${item.selection === "custom" ? "自选" : "全库"}${item.workspaces?.length ? `(${item.workspaces.length}空间)` : ""}`
              : "单工作空间";
          return `<option value="${e(item.id)}" ${item.id === wanted ? "selected" : ""}>${e(date(item.created_at, true))} · ${e(item.id)} · ${scopeTag} · ${item.files} 文件${item.bytes != null ? " · " + size(item.bytes) : ""}</option>`;
        })
        .join("");
      hint.textContent = `备份目录：${data.directory}（共 ${loadedSnapshots.length} 份快照）`;
      updateWorkspaceDropdown();
    } catch (error) {
      if (!controller.signal.aborted && state.dialog === dialog) {
        select.innerHTML = '<option value="">读取快照失败</option>';
        hint.textContent = errorText(error);
      }
    }
  };

  $("rw-source").addEventListener(
    "change",
    () => {
      $("rw-custom-wrap").hidden = $("rw-source").value !== "__custom__";
      if ($("rw-source").value !== "__custom__") loadSnapshots();
    },
    { signal: controller.signal },
  );
  $("rw-load-dir").addEventListener("click", loadSnapshots, { signal: controller.signal });
  $("rw-snapshot").addEventListener("change", updateWorkspaceDropdown, { signal: controller.signal });
  document.querySelectorAll('input[name="rw_mode"]').forEach((radio) => {
    radio.addEventListener(
      "change",
      () => {
        $("rw-dest-wrap").hidden = radio.value !== "new_dir" || !radio.checked;
      },
      { signal: controller.signal },
    );
  });
  await loadSnapshots();
}

function showBackupRestoreInplace(result) {
  $("task-panel").hidden = true;
  openDialog(
    "备份已恢复到当前实验库",
    `<div class="alert success">已校验 SHA256 并完成恢复，相关工作空间的索引已自动重建。</div>
    <div class="verify-grid">
      <div><strong>${result.created || 0}</strong><small>新增 / 补回文件</small></div>
      <div><strong>${result.overwritten || 0}</strong><small>覆盖文件</small></div>
      <div><strong>${result.skipped || 0}</strong><small>跳过文件</small></div>
      <div><strong>${result.rebuilt_workspaces || 1}</strong><small>已重建工作空间</small></div>
    </div>
    <p class="field-hint">快照编号：${e(result.snapshot || "")} · 写入 ${size(result.bytes || 0)}</p>`,
    null,
    { wide: true, kicker: "从备份中恢复" },
  );
}

async function openBackupSnapshots(source) {
  const previousDialog = state.dialog;
  const data = await api("backup/snapshots?" + query(source));
  if (state.dialog !== previousDialog) return;
  if (!data.items.length) {
    openDialog("备份快照", `<p class="prose">${e(data.directory)}</p><p>这个目录还没有可读取的快照。</p>`, null);
    return;
  }
  openDialog(
    "备份快照",
    `<p class="field-hint backup-path">${e(data.directory)}</p>
    <div class="form-grid">
      <div class="form-field"><label for="backup-snapshot">快照</label><select id="backup-snapshot" data-picker-filter>
        ${data.items.map((item) => `<option value="${e(item.id)}" ${item.id === data.latest ? "selected" : ""}>${e(date(item.created_at, true))} · ${e(item.id)} · ${item.scope === "vault" ? (item.selection === "custom" ? `自选(${item.workspaces?.length || 1}空间)` : "全库") : "单空间"} · ${item.files} 个文件</option>`).join("")}
      </select></div>
      <div class="form-field"><label for="backup-filter">按文件路径筛选</label><input id="backup-filter" type="search" placeholder="例如实验编号或文件名" maxlength="4096" data-picker-filter></div>
    </div>
    <p class="field-hint" id="backup-file-status" role="status"></p>
    <div id="backup-file-list"></div>
    <div class="heading-actions">
      <button type="button" class="button small" id="backup-page-previous" disabled>上一页</button>
      <button type="button" class="button small" id="backup-page-next" disabled>下一页</button>
      ${!nasReadOnly() ? `<button type="button" class="button primary" id="backup-restore-inplace-next" disabled>${icon("refresh")}恢复到当前库</button>` : ""}
      <button type="button" class="button" id="backup-restore-next" disabled>${icon("download")}恢复到新目录</button>
    </div>`,
    null,
    { wide: true, kicker: "备份与校验" },
  );
  const dialog = state.dialog;
  const limit = 50;
  let offset = 0, timer, request, selection;
  const restore = $("backup-restore-next");
  const restoreInplace = $("backup-restore-inplace-next");
  const previous = $("backup-page-previous");
  const next = $("backup-page-next");
  const status = $("backup-file-status");
  const loadFiles = async () => {
    request?.abort();
    const active = new AbortController();
    request = active;
    const values = { ...source, snapshot: $("backup-snapshot").value, contains: $("backup-filter").value.trim() };
    restore.disabled = previous.disabled = next.disabled = true;
    if (restoreInplace) restoreInplace.disabled = true;
    status.textContent = "正在读取文件清单…";
    $("backup-file-list").replaceChildren();
    try {
      const files = await api("backup/files?" + query({ ...values, offset, limit }), { signal: active.signal });
      if (active.signal.aborted || state.dialog !== dialog) return;
      status.textContent = files.total
        ? `共 ${files.total} 个文件 · ${size(files.bytes)} · 第 ${offset / limit + 1} / ${Math.ceil(files.total / limit)} 页`
        : "没有匹配的备份文件";
      $("backup-file-list").innerHTML = files.items.length
        ? `<div class="table-wrap"><table><caption class="sr-only">快照文件</caption><thead><tr><th scope="col">文件路径</th><th scope="col">大小</th><th scope="col">操作</th></tr></thead><tbody>${files.items.map((item) =>
          `<tr><td class="backup-path">${e(item.path)}</td><td>${size(item.size)}</td><td><a class="text-button" aria-label="下载 ${e(item.path)}" href="/api/backup/file?${e(query({ ...source, snapshot: values.snapshot, path: item.path }))}" download>下载</a></td></tr>`
        ).join("")}</tbody></table></div>`
        : "";
      selection = { values, destination: files.suggested_destination };
      restore.disabled = !files.total;
      if (restoreInplace) restoreInplace.disabled = !files.total;
      previous.disabled = offset === 0;
      next.disabled = !files.has_more;
    } catch (error) {
      if (!active.signal.aborted && state.dialog === dialog) status.textContent = errorText(error);
    }
  };
  const resetFiles = () => {
    clearTimeout(timer);
    request?.abort();
    offset = 0;
    restore.disabled = previous.disabled = next.disabled = true;
    if (restoreInplace) restoreInplace.disabled = true;
    timer = setTimeout(loadFiles, 200);
  };
  dialog.cleanup = () => { clearTimeout(timer); request?.abort(); };
  $("backup-snapshot").addEventListener("change", resetFiles);
  $("backup-filter").addEventListener("input", resetFiles);
  previous.addEventListener("click", () => { offset -= limit; loadFiles(); });
  next.addEventListener("click", () => { offset += limit; loadFiles(); });
  restore.addEventListener("click", () => openBackupRestore(selection));
  if (restoreInplace) {
    restoreInplace.addEventListener("click", () =>
      openRestoreWizard({
        ...source,
        snapshot: selection?.values?.snapshot || $("backup-snapshot").value,
        contains: selection?.values?.contains || "",
      }),
    );
  }
  await loadFiles();
}


function openBackupRestore({ values, destination }) {
  openDialog(
    "预览恢复",
    `<p class="prose">快照 ${e(values.snapshot)} · ${values.contains ? `文件路径包含「${e(values.contains)}」` : "全部文件"}</p>
    ${field("restore_destination", "恢复目录", destination, {
      required: true, hint: "填写新目录或空目录的绝对路径，位置需与当前实验库和备份目录分开。",
    })}`,
    async (form) => {
      const dialog = state.dialog;
      const args = { ...values, destination: String(form.get("restore_destination")).trim() };
      const preview = await api("backup/preview", { method: "POST", body: JSON.stringify(args) });
      if (state.dialog !== dialog) return;
      if (!preview.files) throw new Error("没有匹配的文件可恢复");
      if (preview.missing_count) throw new Error(`备份缺少 ${preview.missing_count} 个完整文件，包括 ${preview.missing.slice(0, 3).join("、")}。`);
      openDialog(
        "确认恢复备份",
        `<p class="prose">将校验并恢复 ${preview.files} 个文件，共 ${size(preview.bytes)}。</p><p class="backup-path">${e(preview.destination)}</p>`,
        async () => {
          closeDialog(true);
          $("task-panel").hidden = false;
          const result = await runAction("backup.restore", { ...args, destination: preview.destination });
          if (result.cancelled) return;
          if (!state.dialog) showBackupRestore(result);
          else toast("备份恢复完成，可在任务列表查看结果。");
        },
        { label: "恢复文件", kicker: "备份与校验" },
      );
    },
    { label: "预览恢复", kicker: "备份与校验" },
  );
}

function showBackupRestore(result) {
  $("task-panel").hidden = true;
  openDialog(
    "备份已恢复",
    `<p class="prose">已恢复 ${result.files} 个文件，共 ${size(result.bytes)}。</p><p class="backup-path">${e(result.destination)}</p>
    ${result.can_open ? button("backup-open-restored", "打开恢复副本", "folder", `data-id="${e(result.job_id)}"`, true) : ""}
    <p id="backup-open-status" class="field-hint" role="status"></p>`,
    null,
    { kicker: "备份与校验" },
  );
}
