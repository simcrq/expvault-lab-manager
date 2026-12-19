"use strict";

document.addEventListener("click", async (event) => {
  document.querySelectorAll(".experiment-reuse[open]").forEach((menu) => {
    if (!menu.contains(event.target)) menu.open = false;
  });
  const navigation = event.target.closest("[data-nav]");
  if (navigation) {
    event.preventDefault();
    navigate(
      navigation.dataset.nav,
      navigation.dataset.nav === "files" ? state.expId : "",
    );
    return;
  }
  const control = event.target.closest("[data-action]");
  if (!control || control.disabled) return;
  event.preventDefault();
  const action = control.dataset.action;
  try {
    if (nasReadOnly() && nasWriteActions.has(action))
      throw new Error("NAS 当前为只读连接，请在编辑主机修改");
    if (action === "nas-libraries") await openNASLibraries();
    else if (action === "nas-sync-open")
      await openNASSync({ connection_id: control.dataset.id || "" });
    else if (action === "mcp-info") await openMCPDialog();
    else if (action === "nas-connect") openNASConnector();
    else if (action === "nas-open")
      await enterNAS({
        connection_id: control.dataset.id,
        mode: control.dataset.mode,
      });
    else if (action === "nas-refresh") {
      const updated = await api("nas/refresh", { method: "POST", body: "{}" });
      state.session.storage = updated.storage;
      await renderPage();
      toast("已从 NAS 更新资料");
    } else if (action === "reload") await renderPage();
    else if (action === "sync-refresh") await refreshSync();
    else if (action === "sync-download-log") await downloadSyncLog();
    else if (action === "sync-configure") await openSyncSettings();
    else if (action === "sync-resolve")
      await openSyncConflict(control.dataset.id);
    else if (["sync-run", "sync-pause", "sync-resume"].includes(action)) {
      await api("sync/action", {
        method: "POST",
        body: JSON.stringify({ action: action.slice(5) }),
      });
      await refreshSync();
    } else if (["approve-pairing", "reject-pairing"].includes(action)) {
      control.disabled = true;
      try {
        await syncAction(action, { id: control.dataset.id });
        await refreshSync();
        toast(action === "approve-pairing" ? "已确认配对" : "已拒绝配对");
      } finally {
        control.disabled = false;
      }
    } else if (action === "sync-pairing") {
      const pairing = await syncAction("pairing");
      openDialog(
        "局域网同步配对信息",
        `<p class="field-hint">这份信息包含同步密钥，请只交给可信电脑。请将完整信息粘贴到发送电脑的「手动配对」设置。</p><textarea class="sync-pairing-code" rows="7" readonly aria-label="局域网同步配对信息">${e(JSON.stringify(pairing, null, 2))}</textarea>`,
        null,
        { wide: true },
      );
    } else if (action === "workspaces") await openWorkspaces();
    else if (action === "new-workspace") openWorkspaceCreator();
    else if (action === "select-workspace")
      await enterWorkspace(control.dataset.id);
    else if (action === "overview-filter" && control.dataset.filter === "files")
      navigate("files");
    else if (action === "show-running" || action === "overview-filter") {
      const filter = action === "show-running" ? "running" : control.dataset.filter;
      state.status = filter === "all" ? "" : filter;
      state.listQuery = "";
      state.groupFilter = "";
      state.archived = filter === "all";
      state.page = 0;
      clearExperimentSelection();
      navigate("experiments");
    } else if (action === "active-previous" || action === "active-next") {
      state.activePage += action === "active-next" ? 1 : -1;
      await renderPage();
      document
        .querySelector(".active-section")
        ?.scrollIntoView({ block: "start" });
    } else if (action === "edit-status") {
      await openStatusEditor(control.dataset.id);
    } else if (action === "pin-parameter") {
      const key = control.dataset.param;
      const pins = pinnedParameters(state.expId).filter((name) =>
        Object.hasOwn(state.meta.params || {}, name),
      );
      if (!Object.hasOwn(state.meta.params || {}, key)) return;
      if (!pins.includes(key) && pins.length >= 6)
        throw new Error("最多置顶 6 项参数，请先取消一项置顶");
      const updated = pins.includes(key)
        ? pins.filter((item) => item !== key)
        : [...pins, key];
      parameterPins.set(parameterPreferenceKey(state.expId), updated);
      try {
        localStorage.setItem(
          parameterPreferenceKey(state.expId),
          JSON.stringify(updated),
        );
      } catch {
        toast("已置顶；浏览器未允许存储，偏好仅在本次页面中有效。", true);
      }
      $("experiment-parameters").innerHTML = parameterPanel(state.meta);
      applyNASReadOnly();
      [...$("experiment-parameters").querySelectorAll("[data-param]")]
        .find((button) => button.dataset.param === key)
        ?.focus();
    } else if (action === "toggle-detail-panel") {
      const panel = control.dataset.panel;
      if (!["parameters", "measurements"].includes(panel) || !state.meta)
        return;
      const key = detailPanelPreferenceKey(state.expId, panel);
      const collapsed = !detailPanelCollapsed(state.expId, panel);
      collapsedDetailPanels.set(key, collapsed);
      try {
        localStorage.setItem(key, String(collapsed));
      } catch {
        toast(
          "显示状态已切换；浏览器未允许存储，偏好仅在本次页面中有效。",
          true,
        );
      }
      const container = $("experiment-" + panel);
      container.innerHTML =
        panel === "parameters"
          ? parameterPanel(state.meta)
          : measurementPanel(state.meta);
      applyNASReadOnly();
      container
        .querySelector('[data-action="toggle-detail-panel"]')
        ?.focus({ preventScroll: true });
    } else if (action === "toggle-parameters") {
      state.parametersExpanded = !state.parametersExpanded;
      $("experiment-parameters").innerHTML = parameterPanel(state.meta);
      applyNASReadOnly();
      $("experiment-parameters")
        .querySelector('[data-action="toggle-parameters"]')
        ?.focus({ preventScroll: true });
    } else if (action === "close-dialog") closeDialog();
    else if (action === "add-instrument") await openInstrumentEditor();
    else if (action === "edit-instrument")
      await openInstrumentEditor(control.dataset.group);
    else if (action === "delete-instrument")
      await deleteInstrument(control.dataset.group);
    else if (action === "add-measurement")
      await openMeasurementEditor(control.dataset.group);
    else if (action === "edit-measurement" || action === "copy-measurement")
      await openMeasurementEditor(
        control.dataset.group,
        control.dataset.run,
        action === "copy-measurement",
      );
    else if (action === "delete-measurement")
      await deleteMeasurement(control.dataset.group, control.dataset.run);
    else if (action === "new-experiment") await openExperimentEditor();
    else if (action === "edit-experiment") await openExperimentEditor(true);
    else if (action === "manage-experiment-groups") await openGroupManager();
    else if (action === "edit-experiment-groups") await openExperimentGroups();
    else if (action === "bulk-add-groups") await openBulkGroups("add");
    else if (action === "bulk-remove-groups") await openBulkGroups("remove");
    else if (action === "clear-experiment-selection")
      clearExperimentSelection();
    else if (action === "filter-experiment-group") {
      closeDialog();
      if (state.dialog) return;
      clearExperimentSelection();
      state.groupFilter = "group:" + control.dataset.groupName;
      state.listQuery = "";
      state.status = "";
      state.page = 0;
      navigate("experiments");
    } else if (action === "rename-experiment-group")
      await renameExperimentGroup(control.dataset.groupName);
    else if (action === "dissolve-experiment-group") {
      const name = control.dataset.groupName;
      if (
        !confirm(`解散分组「${name}」？只移除分组关系，组内实验和资料会保留。`)
      )
        return;
      const dialog = state.dialog;
      await runAction("groups.dissolve", { name });
      if (state.groupFilter === "group:" + name) state.groupFilter = "";
      clearExperimentSelection();
      if (state.dialog === dialog) {
        closeDialog(true);
        await renderPage();
        await openGroupManager();
      }
      toast("分组已解散，实验和资料已保留");
    } else if (action === "duplicate-experiment")
      await openDuplicateExperiment();
    else if (action === "batch-experiments") await openBatchExperiments();
    else if (action === "template-preview") previewTemplateExperiments();
    else if (action === "template-add-axis") {
      if (document.querySelectorAll(".template-axis-row").length >= 4)
        throw new Error("最多同时组合 4 个变化参数。");
      $("template-axes").insertAdjacentHTML("beforeend", templateAxisRow());
      $("dialog-form").dispatchEvent(new Event("input", { bubbles: true }));
    } else if (action === "template-remove-axis") {
      control.closest(".template-axis-row").remove();
      $("dialog-form").dispatchEvent(new Event("input", { bubbles: true }));
    } else if (action === "open-template-result") {
      closeDialog(true);
      navigate("experiment", control.dataset.id);
    } else if (action === "edit-parameters") {
      await openExperimentEditor(true);
      $("parameter-rows").scrollIntoView({ block: "center" });
      $("parameter-rows")
        .querySelector("input")
        ?.focus({ preventScroll: true });
    } else if (action === "open-experiment")
      navigate("experiment", control.dataset.id);
    else if (action === "add-condition") await openConditionEditor();
    else if (action === "edit-condition")
      await openConditionEditor(control.dataset.cond);
    else if (action === "clone-condition")
      await openConditionEditor("", { cloneFromId: control.dataset.cond });
    else if (action === "batch-conditions") await openBatchConditionsModal();
    else if (action === "seed-condition-from-params") {
      const meta = await api("experiment?" + query({ exp_id: state.expId }));
      state.meta = meta;
      const params = meta.params || {};
      const name = autoNameFromParams(params) || "基准工艺条件";
      const updated = await runAction("conditions.save", {
        exp_id: meta.id,
        expected_revision: meta.revision,
        name,
        sample: meta.device || "",
        status: "tuning",
        params,
      });
      state.meta = updated;
      refreshConditionsView();
      toast("已由基准参数创建第一组工艺条件");
    } else if (action === "delete-condition") {
      const cond = (state.meta?.process_conditions || []).find(
        (c) => c.id === control.dataset.cond,
      );
      if (
        !confirm(
          `删除工艺条件「${cond?.name || ""}」？（已上传的图片和数据原文件仍会安全保留在「文件资料」中）`,
        )
      )
        return;
      const updated = await runAction("conditions.delete", {
        exp_id: state.expId,
        expected_revision: state.meta.revision,
        cond_id: control.dataset.cond,
      });
      state.meta = updated;
      state.condCompare.delete(control.dataset.cond);
      refreshConditionsView();
      toast("工艺条件已删除");
    } else if (action === "condition-upload") {
      const cid = control.dataset.cond;
      pickLocalFiles((files) => quickUploadToCondition(cid, files));
    } else if (action === "condition-pick") {
      await openConditionFilePicker(control.dataset.cond);
    } else if (action === "condition-select-thumb") {
      state.condActiveImage.set(
        control.dataset.cond,
        Number(control.dataset.index),
      );
      refreshConditionsView();
    } else if (action === "condition-lightbox") {
      openConditionLightbox(control.dataset.cond, Number(control.dataset.index || 0));
    } else if (action === "condition-layout") {
      state.condLayout = control.dataset.layout;
      saveLocalPref("expvault.web.cond-layout", state.condLayout);
      refreshConditionsView();
    } else if (action === "condition-filter-status") {
      state.condStatusFilter = control.dataset.status || "";
      refreshConditionsView();
    } else if (action === "history-filter-actor") {
      state.historyActorFilter = control.dataset.actor || "";
      await renderPage();
    } else if (action === "condition-reset-filters") {
      state.condStatusFilter = "";
      state.condQuery = "";
      state.condSort = "";
      refreshConditionsView();
    } else if (action === "compare-conditions") {
      openConditionCompare();
    } else if (action === "clear-cond-compare") {
      state.condCompare.clear();
      refreshConditionsView();
    } else if (action === "condition-export-xlsx") {
      document.querySelectorAll(".cond-export-menu[open]").forEach((el) => (el.open = false));
      await exportConditionsTable("xlsx");
    } else if (action === "condition-export-csv") {
      document.querySelectorAll(".cond-export-menu[open]").forEach((el) => (el.open = false));
      await exportConditionsTable("csv");
    } else if (action === "condition-export-md") {
      document.querySelectorAll(".cond-export-menu[open]").forEach((el) => (el.open = false));
      await exportConditionsTable("md");
    } else if (action === "condition-copy-md") {
      document.querySelectorAll(".cond-export-menu[open]").forEach((el) => (el.open = false));
      await exportConditionsTable("md", { copyOnly: true });
    } else if (
      action === "condition-move-prev" ||
      action === "condition-move-next"
    ) {
      const list = state.meta?.process_conditions || [];
      const ids = list.map((c) => c.id);
      const idx = ids.indexOf(control.dataset.cond);
      const target = action === "condition-move-prev" ? idx - 1 : idx + 1;
      if (idx < 0 || target < 0 || target >= ids.length) return;
      [ids[idx], ids[target]] = [ids[target], ids[idx]];
      const updated = await runAction("conditions.reorder", {
        exp_id: state.expId,
        expected_revision: state.meta.revision,
        order: ids,
      });
      state.meta = updated;
      refreshConditionsView();
    } else if (action === "quick-edit-findings") {
      await openQuickFindingsEditor();
    } else if (action === "inline-edit-field") {
      startInlineFieldEdit(
        control,
        control.dataset.fieldKey,
        control.dataset.fieldLabel || "内容",
      );
    } else if (action === "file-view-mode") {
      state.fileViewMode = control.dataset.mode;
      saveLocalPref("expvault.web.file-view", state.fileViewMode);
      await renderPage();
    } else if (action === "quick-files-upload") {
      pickLocalFiles((files) => quickImportFiles(files));
    } else if (action === "detail-tab") {
      state.tab = control.dataset.tab;
      history.replaceState(
        null,
        "",
        "/?" +
          query({ view: "experiment", exp_id: state.expId, tab: state.tab }),
      );
      await renderPage();
      $("detail-tab-" + state.tab)?.focus({ preventScroll: true });
    } else if (action === "previous-page") {
      state.page--;
      await renderPage();
    } else if (action === "next-page") {
      state.page++;
      await renderPage();
    } else if (action === "files-previous") {
      state.filePage--;
      await renderPage();
    } else if (action === "files-next") {
      state.filePage++;
      await renderPage();
    } else if (action === "add-parameter") {
      $("parameter-rows").insertAdjacentHTML("beforeend", parameterRow());
      setupScientificInputs();
    } else if (action === "remove-parameter")
      control.closest(".parameter-row").remove();
    else if (action === "add-step") await openStepEditor();
    else if (action === "edit-step")
      await openStepEditor(Number(control.dataset.number));
    else if (action === "add-note") await openNote();
    else if (action === "note-references")
      await openNoteReferences(control.dataset.id);
    else if (action === "preview-reference") {
      const all = [
        ...(state.meta?.steps || []),
        ...(state.meta?.journal_blocks || []),
      ].flatMap((record) => record.references || []);
      const reference = all.find(
        (item) =>
          item.exp_id === control.dataset.exp &&
          item.path === control.dataset.path,
      );
      await previewFile(control.dataset.path, control.dataset.exp, reference);
    } else if (action === "download-files") await downloadSelectedFiles();
    else if (action === "edit-file-tags") await editFileTags();
    else if (action === "delete-files") await deleteFiles();
    else if (action === "preview-file") await previewFile(control.dataset.path);
    else if (action === "import") await openImport();
    else if (action === "phone-import") await openImport(true);
    else if (action.startsWith("phone-") || action.startsWith("hotspot-"))
      await phoneAction(action);
    else if (action === "upload-batch-tags") {
      const values = tags($("upload-batch-tags").value);
      state.queue
        .filter((item) => item.checked && !item.done)
        .forEach((item) => {
          item.tagsText = [
            ...new Set([...tags(item.tagsText), ...values]),
          ].join(", ");
        });
      renderUploadList();
    } else if (action === "stop-upload") state.uploadXHR?.abort();
    else if (action === "discard-uploads") {
      const selected = state.queue.filter((item) => item.checked && !item.done);
      if (!selected.length) return;
      if (
        !confirm(`移除 ${selected.length} 项暂存？已导入的实验文件不会受影响。`)
      )
        return;
      const ids = selected
        .filter((item) => item.uploadedId)
        .map((item) => item.uploadedId);
      if (ids.length)
        await runAction("uploads.discard", {
          exp_id: state.expId,
          upload_ids: ids,
        });
      const keys = new Set(selected.map((item) => item.key));
      state.queue = state.queue.filter((item) => !keys.has(item.key));
      renderUploadList();
    } else if (action === "delete-experiment") {
      await openDeleteExperiment(control.dataset.id || state.expId);
    } else if (action === "toggle-archive-row") {
      await toggleRowArchive(control.dataset.id);
    } else if (action === "bulk-archive") {
      await openBulkArchive(true);
    } else if (action === "bulk-unarchive") {
      await openBulkArchive(false);
    } else if (action === "transfer-experiment") {
      await openTransferExperiments([control.dataset.id || state.expId]);
    } else if (action === "bulk-transfer") {
      await openTransferExperiments([...state.experimentSelection]);
    } else if (action === "archive") {
      const meta = await api("experiment?" + query({ exp_id: state.expId }));
      if (
        !confirm(
          meta.archived
            ? "恢复此实验到已完成状态？"
            : "归档此实验？全部数据和记录都会保留。",
        )
      )
        return;
      await runAction("experiments.archive", {
        exp_id: meta.id,
        archived: !meta.archived,
        expected_revision: meta.revision,
      });
      toast(meta.archived ? "实验已恢复" : "实验已归档");
      await renderPage();
    } else if (action === "scan") {
      await runAction("experiments.scan", { exp_id: state.expId });
      toast("目录扫描完成，文件已登记");
      await renderPage();
    } else if (action === "verify" || action === "verify-selected") {
      const expId =
        action === "verify-selected"
          ? $("verify-experiment").value
          : state.expId;
      $("task-panel").hidden = false;
      await runAction("experiments.verify", { exp_id: expId });
      const job = [...state.jobs.values()]
        .reverse()
        .find(
          (item) =>
            item.operation === "experiments.verify" && item.exp_id === expId,
        );
      showJobResult(job);
    } else if (action === "backup-directory") {
      openBackupDirectory();
    } else if (action === "restore-wizard") {
      await openRestoreWizard();
    } else if (action === "backup-restore-target") {
      await openRestoreWizard({ target: control.dataset.target });
    } else if (action === "restore-from-history") {
      await openRestoreWizard({
        target: control.dataset.target,
        snapshot: control.dataset.snapshot,
      });
    } else if (action === "backup-browse") {
      await openBackupSnapshots({ target: control.dataset.target });
    } else if (action === "backup-open-restored") {
      control.disabled = true;
      $("backup-open-status").textContent = "正在建立恢复副本的索引…";
      try {
        const result = await api("backup/open", { method: "POST", body: JSON.stringify({ id: control.dataset.id }) });
        if (control.isConnected) {
          closeDialog(true);
          location.assign(result.url);
        }
      } finally {
        control.disabled = false;
        if (control.isConnected) $("backup-open-status").textContent = "";
      }
    } else if (action === "backup-scope-all") {
      state.backupScopeMode = "all";
      const panel = document.querySelector(".backup-scope-panel");
      if (panel) {
        state.backupSelectedWorkspaces = new Set(
          [...panel.querySelectorAll("[data-backup-ws]")].map((b) => b.dataset.backupWs),
        );
      }
      syncBackupScopeUI();
    } else if (action === "backup-scope-current") {
      const panel = document.querySelector(".backup-scope-panel");
      const currentWs = panel?.dataset.currentWs || "default";
      state.backupScopeMode = "custom";
      state.backupSelectedWorkspaces = new Set([currentWs]);
      syncBackupScopeUI();
    } else if (action === "backup") {
      const panel = document.querySelector(".backup-scope-panel");
      const allBoxes = panel ? [...panel.querySelectorAll("[data-backup-ws]")] : [];
      const payload = { target: control.dataset.target, scope: "vault" };
      if (state.backupScopeMode === "custom") {
        const picked = [...(state.backupSelectedWorkspaces || [])];
        if (!picked.length) throw new Error("请至少勾选一个要备份的工作空间");
        if (allBoxes.length && picked.length < allBoxes.length) {
          payload.workspace_ids = picked;
        }
      }
      $("task-panel").hidden = false;
      const result = await runAction("backup.create", payload);
      $("task-panel").hidden = true;
      const wsCnt = (result.workspaces || []).length;
      const scopeHint =
        result.selection === "custom"
          ? `已备份所选 ${wsCnt} 个工作空间`
          : `全库备份已完成（覆盖 ${wsCnt || 1} 个工作空间）`;
      toast(`${scopeHint} · ${result.stats?.files || 0} 个文件`);
      await renderPage();
    } else if (action === "export-html" || action === "export-xlsx") {
      await runAction("reports.export", {
        format: action === "export-html" ? "html" : "xlsx",
      });
      const job = [...state.jobs.values()]
        .reverse()
        .find((item) => item.operation === "reports.export");
      showJobResult(job);
    } else if (action === "cancel-job") {
      await api("jobs/" + encodeURIComponent(control.dataset.id) + "/cancel", {
        method: "POST",
        body: "{}",
      });
      toast("正在取消导入，已完成文件会保留");
    } else if (action === "job-result")
      showJobResult(state.jobs.get(control.dataset.id));
  } catch (error) {
    if (action.startsWith("template-") && state.dialog?.templateMeta) {
      $("dialog-error").textContent = errorText(error);
      $("dialog-error").hidden = false;
    } else toast(errorText(error), true);
  }
});

document.addEventListener("change", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (target.name === "backup_scope_mode") {
    state.backupScopeMode = target.value === "custom" ? "custom" : "all";
    syncBackupScopeUI();
  } else if (target.dataset.backupWs) {
    const panel = document.querySelector(".backup-scope-panel");
    const allIds = panel
      ? [...panel.querySelectorAll("[data-backup-ws]")].map((b) => b.dataset.backupWs)
      : [];
    if (!state.backupSelectedWorkspaces) {
      state.backupSelectedWorkspaces = new Set(allIds);
    }
    if (target.checked) state.backupSelectedWorkspaces.add(target.dataset.backupWs);
    else state.backupSelectedWorkspaces.delete(target.dataset.backupWs);
    state.backupScopeMode =
      allIds.length && state.backupSelectedWorkspaces.size === allIds.length
        ? "all"
        : "custom";
    syncBackupScopeUI();
  }
});

boot();
