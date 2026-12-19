"use strict";

function updateSelection() {
  if ($("selected-count"))
    $("selected-count").textContent = state.selected.size
      ? `已选择 ${state.selected.size} 个文件`
      : `本页 ${state.files.length} 个文件`;
  if ($("file-download-button"))
    $("file-download-button").disabled = !state.selected.size;
  if ($("file-tag-button"))
    $("file-tag-button").disabled = nasReadOnly() || !state.selected.size;
  if ($("file-delete-button"))
    $("file-delete-button").disabled = nasReadOnly() || !state.selected.size;
}

async function downloadSelectedFiles() {
  const paths = [...state.selected];
  if (!paths.length) return;
  const btn = $("file-download-button");
  if (btn) btn.disabled = true;
  try {
    toast(`正在打包 ${paths.length} 个文件…`);
    const result = await runAction("files.export", {
      exp_id: state.expId,
      paths,
    });
    if (result?.cancelled) {
      toast("已取消打包下载");
      return;
    }
    const link = document.createElement("a");
    link.href = result.url;
    link.download = result.name;
    document.body.append(link);
    link.click();
    link.remove();
    toast(`已开始下载 ${result.name}（${result.count} 个文件，${size(result.bytes)}）`);
  } finally {
    updateSelection();
  }
}


async function editFileTags() {
  const paths = [...state.selected];
  if (!paths.length) return;
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  const initial =
    paths.length === 1
      ? state.files.find((f) => f.relpath === paths[0])?.tags?.join(", ") || ""
      : "";
  openDialog(
    `修改 ${paths.length} 个文件的标签`,
    `${field("tags", "文件标签", initial, { hint: "支持中文、空格；逗号分隔。选择替换时留空可清除标签。" })}<div class="form-divider">保存方式</div><label class="checkbox-label"><input name="merge" type="checkbox" ${paths.length > 1 ? "checked" : ""}>追加到已有标签，保留原标签</label><ul class="result-list">${paths.map((p) => `<li>${e(p)}</li>`).join("")}</ul>`,
    async (form) => {
      await runAction("files.tags", {
        exp_id: meta.id,
        paths,
        tags: tags(form.get("tags")),
        merge: form.has("merge"),
        expected_revision: meta.revision,
      });
      closeDialog(true);
      toast("文件标签已保存");
      await renderPage();
    },
    { label: "保存文件标签" },
  );
}
async function deleteFiles() {
  const paths = [...state.selected];
  if (!paths.length) return;
  const meta = await api("experiment?" + query({ exp_id: state.expId }));
  const plan = await api(
    "delete-preview?" +
      query({ exp_id: meta.id, paths: JSON.stringify(paths) }),
  );
  openDialog(
    "确认删除所选实验文件",
    `<div class="alert warning">将从本机实验目录删除 ${plan.files} 个文件，共 ${size(plan.bytes)}。如需恢复，必须使用此前的备份。</div><ul class="result-list">${plan.paths.map((p) => `<li>${e(p)}</li>`).join("")}</ul>${field("confirmation", "输入 DELETE 确认删除", "", { required: true })}`,
    async (form) => {
      if (form.get("confirmation") !== "DELETE")
        throw new Error("请输入大写 DELETE 确认");
      await runAction("files.remove", {
        exp_id: meta.id,
        paths: plan.paths,
        confirmation: "DELETE",
        expected_revision: meta.revision,
      });
      closeDialog(true);
      toast("所选文件已删除");
      await renderPage();
    },
    { label: "删除文件" },
  );
  $("dialog-submit").classList.add("danger");
}
async function previewFile(path, expId = state.expId, reference = null) {
  const f =
    reference ||
    (expId === state.expId
      ? state.files.find((item) => item.relpath === path)
      : null);
  const type = kind(path);
  let html;
  if (type === "图片")
    html = `<img id="preview-image" class="preview-media" src="${e(fileURL(path, false, expId))}" alt="${e(path)}"><p id="preview-fallback" class="field-hint" hidden>当前浏览器无法显示此图片格式，可下载原文件打开。</p>`;
  else if (type === "视频")
    html = `<video class="preview-media" src="${e(fileURL(path, false, expId))}" controls preload="metadata"></video><p class="field-hint">若浏览器不支持当前视频编码，可下载原片使用本机应用播放。</p>`;
  else {
    try {
      const value = await api("file-text?" + query({ exp_id: expId, path }));
      html = `<pre class="preview-text">${e(value.text)}</pre>${value.truncated ? '<p class="field-hint">此处仅展示前 200 KB，完整内容请下载。</p>' : ""}`;
    } catch (error) {
      html = `<div class="alert">${e(errorText(error))}</div>`;
    }
  }
  openDialog(
    path,
    `${html}<div class="preview-meta"><span>${e(type)}${f ? " · " + size(f.size) : ""}</span><a class="button small" href="${e(fileURL(path, true, expId))}" download>${icon("download")}下载原文件</a></div><div class="tag-line">${tagHTML(f?.current_tags || f?.tags)}</div>${reference?.changed ? '<p class="alert warning">原文件状态已变化，建议校验来源实验；下面的摘要为引用时记录的版本。</p>' : ""}${f?.sha256 ? `<div class="hash-value">SHA256 · ${e(f.sha256)}</div>` : ""}`,
    null,
    { wide: true, kicker: "文件预览" },
  );
  $("preview-image")?.addEventListener("error", () => {
    $("preview-image").hidden = true;
    $("preview-fallback").hidden = false;
  });
}

function splitFileName(relative) {
  const base = String(relative || "").split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  if (dot > 0 && dot < base.length - 1) {
    return { stem: base.slice(0, dot), ext: base.slice(dot) };
  }
  return { stem: base, ext: "" };
}

async function openImport(showPhone = false) {
  if (!state.expId) {
    navigate("files");
    return;
  }
  const expId = state.expId;
  const uploads = await api("uploads?" + query({ exp_id: expId }));
  state.queue = uploads.items.map((item) => {
    const parts = splitFileName(item.relative);
    return {
      key: uuid(),
      uploadedId: item.id,
      relative: item.relative,
      name: item.name,
      origStem: parts.stem,
      renameStem: parts.stem,
      ext: parts.ext,
      size: item.size,
      tagsText: (item.tags || []).join(", "),
      checked: true,
      state: "已传到电脑 · 等待导入",
    };
  });
  openDialog(
    "导入实验资料",
    `<div class="alert">${icon("info")}工作空间：${scientificHTML(state.session.workspace?.name || state.session.project)} · 目标实验：${scientificHTML(state.meta?.title || expId)}。上传先进入暂存，确认导入后才归入实验并登记哈希。</div><div class="form-divider">添加图片、视频或数据</div><div id="upload-drop" class="upload-drop">${icon("upload")}<h3>拖入文件，或从设备中选择</h3><p>图片、视频、CSV / Excel 与仪器原始文件，保留原格式。</p><div class="toolbar-group"><label class="button small" for="upload-files">选择文件</label><label class="button small" for="upload-folder">选择文件夹</label></div><input id="upload-files" type="file" multiple hidden><input id="upload-folder" type="file" multiple webkitdirectory hidden></div><div class="batch-toolbar"><input id="upload-batch-tags" type="text" placeholder="批量标签，例如 样品 A, 退火前" aria-label="批量文件标签"><button class="button small" type="button" data-action="upload-batch-tags">追加到勾选文件</button></div><div id="upload-list" class="upload-list"></div><div class="upload-options"><label for="upload-role">存放位置</label><select id="upload-role"><option value="auto">按类型：图片 / 视频 → 记录；数据 → 原始数据</option>${state.session.roles.map((r) => `<option value="${e(r.role)}">${e(r.label)}</option>`).join("")}</select><label class="checkbox-label"><input id="upload-deduplicate" type="checkbox" checked>相同内容去重并合并标签</label><button type="button" class="button small subtle" data-action="stop-upload">停止当前发送</button></div><p class="field-hint">手机使用系统文件选择器可选照片和视频。校园网隔离时请使用独立热点、USB 共享网络，或先从手机 / U 盘复制到电脑后在本机浏览器选择。</p><button class="button small subtle" type="button" data-action="discard-uploads">移除勾选的暂存文件</button>`,
    async () => {
      const selected = state.queue.filter((item) => item.checked && !item.done);
      if (!selected.length) throw new Error("请先选择或勾选需要导入的文件");
      const failures = [];
      for (const item of selected) {
        if (item.uploadedId) continue;
        try {
          const uploaded = await uploadFile(item, expId);
          item.uploadedId = uploaded.id;
          item.state = "已传到电脑 · 等待导入";
        } catch (error) {
          item.state = "发送失败：" + errorText(error);
          failures.push(item);
        }
        renderUploadList();
      }
      const ready = selected.filter((item) => item.uploadedId);
      if (ready.length) {
        const labels = {};
        const fileNames = {};
        ready.forEach((item) => {
          labels[item.uploadedId] = tags(item.tagsText);
          const nextStem = String(item.renameStem || "").trim();
          if (nextStem && nextStem !== item.origStem) {
            fileNames[item.uploadedId] = nextStem + (item.ext || "");
          }
        });
        const payload = {
          exp_id: expId,
          upload_ids: ready.map((item) => item.uploadedId),
          role: $("upload-role").value,
          deduplicate: $("upload-deduplicate").checked,
          file_tags: labels,
        };
        if (Object.keys(fileNames).length) payload.file_names = fileNames;
        const result = await runAction("files.import", payload);
        const completed = new Set([...result.imported, ...result.duplicates]);
        for (const item of ready) {
          if (completed.has(item.uploadedId)) {
            item.done = true;
            item.checked = false;
            item.state = result.duplicates.includes(item.uploadedId)
              ? "重复已跳过 · 标签已合并"
              : "已导入并完成校验";
          } else {
            item.state =
              result.errors.find((error) => error.key === item.uploadedId)
                ?.error || "未完成，可重试";
          }
        }
        renderUploadList();
        if (!failures.length && !result.errors.length && !result.cancelled) {
          closeDialog(true);
          toast(
            `已导入 ${result.imported.length} 个，重复 ${result.duplicates.length} 个`,
          );
          await renderPage();
          return;
        }
      }
      $("dialog-error").textContent =
        "部分文件未完成，成功文件已保留；请检查清单后重试。";
      $("dialog-error").hidden = false;
    },
    { wide: true, label: "发送并导入", kicker: "文件、视频与数据" },
  );
  const transfer = {
    expId,
    active: true,
    busy: false,
    connectivity: null,
    pairing: null,
  };
  state.dialog.transfer = transfer;
  state.dialog.cleanup = () => {
    transfer.active = false;
    clearTimeout(transfer.timer);
    state.queue.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
  };
  $("upload-drop").insertAdjacentHTML(
    "beforebegin",
    `
    <div class="transfer-methods">
      <details id="phone-panel" class="transfer-method">
        <summary>手机扫码传入 <span>校园网可切换电脑热点</span></summary>
        <p class="field-hint">同一校园网也可能无法互通。建议先连电脑热点，再扫描资料二维码；保持手机屏幕点亮。</p>
        ${state.session.storage?.mode === "writer" ? '<p class="field-hint">手机扫码后可选择直传到 NAS 的当前实验，或先发送到电脑暂存。</p>' : ""}
        <div id="phone-controls"><p class="field-hint">正在读取电脑网卡…</p></div>
        <p id="phone-error" class="error-text" role="status" hidden></p>
        <div id="phone-codes" class="phone-codes"></div>
      </details>
      <div class="transfer-method wechat-transfer">
        <strong>微信网页文件传输助手</strong>
        <p>校园网无法直连时，可通过微信中转。手机扫码打开官方助手，发送后在网页下载原文件，再用下方「选择文件」导入并打标签。</p>
        <p class="original-reminder"><strong>照片请勾选「原图」；视频优先按「文件」发送原始视频，避免压缩。</strong></p>
        <a class="button small" href="https://filehelper.weixin.qq.com/" target="_blank" rel="noopener noreferrer">打开微信文件传输助手 ↗</a>
      </div>
    </div>`,
  );
  $("phone-panel").addEventListener("toggle", () => {
    if ($("phone-panel")?.open && !transfer.connectivity && !transfer.busy)
      phoneAction("phone-refresh");
  });
  if (showPhone) $("phone-panel").open = true;
  pollPhoneInbox(transfer);
  renderUploadList();
  const addFiles = (files) => {
    for (const file of files) {
      const relative = file.webkitRelativePath || file.name;
      const key = [relative, file.size, file.lastModified].join("|");
      if (state.queue.some((item) => item.sourceKey === key && !item.done))
        continue;
      const parts = splitFileName(relative);
      const previewUrl =
        kind(relative) === "图片" ? URL.createObjectURL(file) : "";
      state.queue.push({
        key: uuid(),
        sourceKey: key,
        file,
        previewUrl,
        relative,
        name: file.name,
        origStem: parts.stem,
        renameStem: parts.stem,
        ext: parts.ext,
        size: file.size,
        tagsText: $("upload-batch-tags").value,
        checked: true,
        state: "待发送",
      });
    }
    if (state.dialog) state.dialog.dirty = true;
    renderUploadList();
  };
  $("upload-files").addEventListener("change", (event) => {
    addFiles(event.target.files);
    event.target.value = "";
  });
  $("upload-folder").addEventListener("change", (event) => {
    addFiles(event.target.files);
    event.target.value = "";
  });
  const drop = $("upload-drop");
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("dragging");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragging"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("dragging");
    addFiles(event.dataTransfer.files);
  });
}

function renderPhone(transfer) {
  if (!transfer.active || !transfer.connectivity) return;
  const data = transfer.connectivity,
    hotspot = data.hotspot;
  const previous = $("phone-interface")?.value;
  $("phone-controls").innerHTML = `
    ${data.local_controls ? `<div class="toolbar-group">${button("hotspot-start", "一键开启 Windows 热点并生成二维码", "upload")}${button("hotspot-refresh", "刷新热点状态", "refresh")}${button("hotspot-settings", "打开系统热点设置", "settings")}${hotspot?.started_by_app ? button("hotspot-stop", "关闭本次开启的热点", "close") : ""}</div>` : data.windows ? '<p class="field-hint">请在电脑本机浏览器（127.0.0.1）中开启热点并读取连接二维码。</p>' : '<p class="field-hint">Mac 可使用已有热点、USB 共享网络或可互通的局域网。</p>'}
    ${hotspot ? `<p class="field-hint">${e(hotspot.message)}${hotspot.started_by_app ? "；关闭网页服务时会尝试关闭本次开启的热点。" : ""}</p>` : ""}
    <div class="network-picker"><label for="phone-interface">电脑接收网卡</label><select id="phone-interface" data-transfer-control>${data.interfaces.map((item) => `<option value="${e(item.address)}" ${previous === item.address ? "selected" : ""}>${e(item.name)} · ${e(item.address)}${item.hotspot ? " · 热点" : ""}</option>`).join("")}</select>${button("phone-create", "生成资料二维码", "upload")}${button("phone-refresh", "刷新网卡", "refresh")}</div>
    ${!data.interfaces.length ? '<p class="field-hint">未发现可用的局域网 IPv4 地址。请连接网络 / 开启热点后刷新，也可使用微信或 U 盘传入。</p>' : ""}`;
  const pair = transfer.pairing;
  $("phone-codes").innerHTML = `
    ${hotspot?.wifi_qr ? `<section class="qr-card"><strong>1 · 扫码连接电脑热点</strong><div class="qr-image">${hotspot.wifi_qr}</div><span>${e(hotspot.ssid)}</span><details><summary>查看连接密码</summary><span class="mono">${e(hotspot.password)}</span></details><p>使用手机系统相机或 WLAN 扫一扫连接；不识别时可手动输入名称和密码。</p></section>` : ""}
    ${pair ? `<section class="qr-card"><strong>${hotspot?.wifi_qr ? "2" : "下一步"} · 扫码传入实验资料</strong><div class="qr-image">${pair.qr_svg}</div><p>已接收 ${pair.received} 个文件 · 剩余 ${Math.ceil(pair.expires_in / 60)} 分钟。此链接仅接收当前实验的文件。</p><a class="text-button" href="${e(pair.url)}" target="_blank" rel="noopener noreferrer">打开手机上传页 ↗</a><input aria-label="手机资料上传链接" type="text" value="${e(pair.url)}" readonly><button type="button" class="button small" data-action="phone-stop">关闭此资料二维码</button></section>` : ""}`;
  $("phone-controls")
    .querySelectorAll("button")
    .forEach((button) => (button.disabled = transfer.busy));
  if (!data.interfaces.length)
    $("phone-controls").querySelector('[data-action="phone-create"]').disabled =
      true;
}

async function phoneAction(action) {
  const transfer = state.dialog?.transfer;
  if (!transfer?.active || transfer.busy) return;
  const host = $("phone-interface")?.value;
  transfer.busy = true;
  renderPhone(transfer);
  $("phone-error").hidden = true;
  try {
    if (action === "phone-refresh") {
      const data = await api("connectivity");
      transfer.connectivity = {
        ...data,
        hotspot: transfer.connectivity?.hotspot || null,
      };
    } else if (action.startsWith("hotspot-")) {
      const data = await api("connectivity/hotspot", {
        method: "POST",
        body: JSON.stringify({
          action: action.slice(8) === "refresh" ? "status" : action.slice(8),
        }),
      });
      if (action !== "hotspot-settings") transfer.connectivity = data;
      if (
        action === "hotspot-start" &&
        data.hotspot?.ok &&
        data.hotspot.state === "On"
      ) {
        const address = data.interfaces.find((item) => item.hotspot)?.address;
        if (address)
          transfer.pairing = await api("pairings", {
            method: "POST",
            body: JSON.stringify({ exp_id: transfer.expId, host: address }),
          });
        else
          throw new Error(
            "热点已开启，尚未识别到热点网卡。请稍后刷新热点状态，选择实际热点地址后生成资料二维码。",
          );
      }
      if (action === "hotspot-stop" && data.hotspot?.state === "Off")
        transfer.pairing = null;
      if (
        action === "hotspot-start" &&
        data.hotspot?.state === "On" &&
        !data.hotspot.wifi_qr
      )
        throw new Error(
          "热点已开启，但无法读取名称和密码。请打开系统热点设置查看，连接后再扫描资料二维码。",
        );
      if (data.hotspot && !data.hotspot.ok)
        throw new Error(data.hotspot.message);
    } else if (action === "phone-create") {
      if (!host) throw new Error("请先选择可用的接收网卡");
      transfer.pairing = await api("pairings", {
        method: "POST",
        body: JSON.stringify({ exp_id: transfer.expId, host }),
      });
    } else if (action === "phone-stop" && transfer.pairing) {
      await api("pairings/stop", {
        method: "POST",
        body: JSON.stringify({ id: transfer.pairing.id }),
      });
      transfer.pairing = null;
    }
  } catch (error) {
    if (transfer.active) {
      if (!transfer.connectivity)
        $("phone-controls").innerHTML = button(
          "phone-refresh",
          "重试读取网卡",
          "refresh",
        );
      $("phone-error").textContent = errorText(error);
      $("phone-error").hidden = false;
    }
  } finally {
    transfer.busy = false;
    renderPhone(transfer);
  }
}

async function pollPhoneInbox(transfer) {
  try {
    const uploads = await api("uploads?" + query({ exp_id: transfer.expId }));
    if (!transfer.active) return;
    if ($("dialog-submit").disabled || state.uploadXHR) {
      transfer.timer = setTimeout(() => pollPhoneInbox(transfer), 2000);
      return;
    }
    let added = false;
    for (const item of uploads.items) {
      if (state.queue.some((entry) => entry.uploadedId === item.id)) continue;
      const parts = splitFileName(item.relative);
      state.queue.push({
        key: uuid(),
        uploadedId: item.id,
        relative: item.relative,
        name: item.name,
        origStem: parts.stem,
        renameStem: parts.stem,
        ext: parts.ext,
        size: item.size,
        tagsText: (item.tags || []).join(", "),
        checked: true,
        state: "已传到电脑 · 等待导入",
      });
      added = true;
    }
    if (added) renderUploadList();
    if (transfer.pairing && !transfer.busy) {
      try {
        const pair = await api(
          "pairings?" + query({ id: transfer.pairing.id }),
        );
        if (transfer.active && transfer.pairing?.id === pair.id) {
          const changed =
            transfer.pairing.received !== pair.received ||
            Math.ceil(transfer.pairing.expires_in / 60) !==
              Math.ceil(pair.expires_in / 60);
          transfer.pairing = pair;
          if (changed) renderPhone(transfer);
        }
      } catch (error) {
        if (transfer.active && error.status === 404) {
          transfer.pairing = null;
          renderPhone(transfer);
        }
      }
    }
  } catch {
    /* A later poll recovers after a transient network failure. */
  }
  if (transfer.active)
    transfer.timer = setTimeout(() => pollPhoneInbox(transfer), 2000);
}
function renderUploadList() {
  if (!$("upload-list")) return;
  $("upload-list").innerHTML =
    state.queue
      .map((item, index) => {
        const leading = item.previewUrl
          ? `<img class="upload-thumb" src="${e(item.previewUrl)}" alt="">`
          : `<span class="type-icon">${kindIcon(item.relative)}</span>`;
        return `<div class="upload-row"><input type="checkbox" data-upload-check="${index}" ${item.checked ? "checked" : ""} ${item.done ? "disabled" : ""} aria-label="选择 ${e(item.relative)}">${leading}<div class="upload-main"><div class="upload-rename-wrap"><input type="text" class="upload-rename-input" data-upload-name="${index}" value="${e(item.renameStem ?? item.origStem ?? "")}" placeholder="新文件名（留空保持原名）" title="导入时重命名（原文件：${e(item.relative)}）" aria-label="重命名 ${e(item.relative)}" ${item.done ? "disabled" : ""}>${item.ext ? `<span class="upload-rename-ext">${e(item.ext)}</span>` : ""}</div><small class="upload-meta" title="${e(item.relative)}">${e(item.relative)} · ${size(item.size)} · ${e(item.state)}</small></div><input type="text" class="upload-tags-input" data-upload-tags="${index}" value="${e(item.tagsText)}" placeholder="此文件的标签，逗号分隔" aria-label="${e(item.relative)} 的文件标签" ${item.done ? "disabled" : ""}></div>`;
      })
      .join("") ||
    '<div class="task-empty">尚未添加文件。刷新页面后，已上传的暂存文件仍可恢复。</div>';
  document.querySelectorAll("[data-upload-check]").forEach((input) =>
    input.addEventListener("change", () => {
      state.queue[Number(input.dataset.uploadCheck)].checked = input.checked;
    }),
  );
  document.querySelectorAll("[data-upload-name]").forEach((input) =>
    input.addEventListener("input", () => {
      state.queue[Number(input.dataset.uploadName)].renameStem = input.value;
    }),
  );
  document.querySelectorAll("[data-upload-tags]").forEach((input) =>
    input.addEventListener("input", () => {
      state.queue[Number(input.dataset.uploadTags)].tagsText = input.value;
    }),
  );
}
function uploadFile(item, expId, updateQueue = true) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    state.uploadXHR = xhr;
    xhr.open("POST", "/api/uploads?" + query({ exp_id: expId }));
    xhr.timeout = 3600000;
    if (token) xhr.setRequestHeader("Authorization", "Bearer " + token);
    xhr.setRequestHeader("X-Expvault-Request", "1");
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(item.file.name));
    xhr.setRequestHeader("X-File-Relative", encodeURIComponent(item.relative));
    xhr.setRequestHeader(
      "X-File-Tags",
      encodeURIComponent(item.tagsText || ""),
    );
    const finish = () => {
      if (state.uploadXHR === xhr) state.uploadXHR = null;
    };
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        item.state =
          "发送中 " +
          Math.round((event.loaded / Math.max(event.total, 1)) * 100) +
          "%";
        if (updateQueue) renderUploadList();
      }
    };
    xhr.onload = () => {
      finish();
      let value;
      try {
        value = JSON.parse(xhr.responseText);
      } catch {
        reject(new Error("电脑端返回了无效响应，请刷新暂存列表核对"));
        return;
      }
      xhr.status === 201
        ? resolve(value)
        : reject(new Error(value.error || "上传失败"));
    };
    xhr.onerror = () => {
      finish();
      reject(new Error("连接中断，请检查网络并重新打开暂存清单核对"));
    };
    xhr.onabort = () => {
      finish();
      reject(new Error("发送已停止"));
    };
    xhr.ontimeout = () => {
      finish();
      reject(new Error("发送超时，请保持浏览器前台后重试"));
    };
    xhr.send(item.file);
  });
}

function rememberJob(id) {
  let ids = [];
  try {
    ids = JSON.parse(sessionStorage.getItem("expvault.web.jobs") || "[]");
  } catch {}
  sessionStorage.setItem(
    "expvault.web.jobs",
    JSON.stringify([...new Set([id, ...ids])].slice(0, 30)),
  );
}
function renderTasks() {
  const jobs = [...state.jobs.values()].reverse().slice(0, 15);
  const count = jobs.filter((job) => pendingStatuses.has(job.status)).length;
  $("task-count").textContent = String(count);
  $("task-count").hidden = !count;
  $("task-list").innerHTML =
    jobs
      .map(
        (job) =>
          `<article class="task-row"><strong>${e(operationNames[job.operation] || job.operation)}</strong><p>${e(job.message)}</p>${pendingStatuses.has(job.status) ? `<progress max="100" value="${job.progress || 0}"></progress>` : ""}<footer><span>${e({ queued: "等待中", running: "进行中", succeeded: "已完成", failed: "未完成", partial: "部分完成", cancelled: "已取消", interrupted: "需要核对", unconfirmed: "连接中断" }[job.status] || job.status)}</span>${pendingStatuses.has(job.status) && job.can_cancel ? `<button class="text-button" data-action="cancel-job" data-id="${e(job.id)}">${job.operation === "backup.restore" ? "取消恢复" : job.operation === "files.export" ? "取消打包" : "取消导入"}</button>` : ""}${job.status === "succeeded" && ["experiments.verify", "backup.create", "backup.restore", "reports.export", "files.export", "experiments.duplicate", "experiments.batch"].includes(job.operation) ? `<button class="text-button" data-action="job-result" data-id="${e(job.id)}">查看结果</button>` : ""}</footer></article>`,
      )
      .join("") || '<div class="task-empty">还没有后台任务</div>';
}
function watchJob(job) {
  state.jobs.set(job.id, job);
  renderTasks();
  if (state.watchers.has(job.id)) return state.watchers.get(job.id);
  const promise = (async () => {
    let current = job,
      failures = 0,
      attempt = 0;
    while (pendingStatuses.has(current.status)) {
      const wait = attempt === 0 ? 70 : attempt === 1 ? 140 : attempt === 2 ? 260 : 500;
      attempt++;
      await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        current = await api("jobs/" + encodeURIComponent(job.id));
        failures = 0;
        state.jobs.set(current.id, current);
        renderTasks();
      } catch (error) {
        if (++failures >= 3) {
          current = {
            ...current,
            status: "unconfirmed",
            message: "连接中断，操作结果未确认。请恢复连接后刷新页面核对。",
          };
          state.jobs.set(current.id, current);
          renderTasks();
          throw error;
        }
      }
    }
    return current;
  })();
  state.watchers.set(job.id, promise);
  promise.finally(() => state.watchers.delete(job.id)).catch(() => {});
  return promise;
}
async function runAction(operation, args) {
  if (
    nasReadOnly() &&
    !["reports.export", "conditions.export", "files.export", "experiments.verify", "backup.restore"].includes(operation)
  )
    throw new Error("NAS 当前为只读连接，请在编辑主机修改");
  const requestId = uuid();
  rememberJob(requestId);
  let job;
  try {
    job = await api("actions", {
      method: "POST",
      body: JSON.stringify({
        request_id: requestId,
        operation,
        arguments: args,
      }),
    });
  } catch (error) {
    if (!error.status) {
      try {
        job = await api("jobs/" + requestId);
      } catch {
        throw new Error(
          "连接中断，结果尚未确认。请刷新页面核对，避免重复操作。",
        );
      }
    } else throw error;
  }
  const result = await watchJob(job);
  if (!["succeeded", "partial", "cancelled"].includes(result.status))
    throw new Error(result.message);
  return result.result;
}
async function restoreJobs() {
  let ids = [];
  try {
    ids = JSON.parse(sessionStorage.getItem("expvault.web.jobs") || "[]");
  } catch {}
  try {
    const active = await api("jobs");
    ids = [...new Set([...active.items.map((job) => job.id), ...ids])];
  } catch {}
  await Promise.all(
    ids.slice(0, 30).map(async (id) => {
      try {
        const job = await api("jobs/" + encodeURIComponent(id));
        state.jobs.set(id, job);
        if (pendingStatuses.has(job.status)) watchJob(job).catch(() => {});
      } catch {}
    }),
  );
  renderTasks();
}
function showJobResult(job) {
  if (
    ["experiments.duplicate", "experiments.batch"].includes(job.operation) &&
    state.dialog?.dirty &&
    !confirm("当前窗口有未保存的内容，确定关闭并查看生成结果？")
  )
    return;
  $("task-panel").hidden = true;
  const result = job.result;
  if (!result) return;
  if (job.operation === "experiments.batch") {
    showTemplateResults(result);
    return;
  }
  if (job.operation === "experiments.duplicate") {
    closeDialog(true);
    navigate("experiment", result.id);
    return;
  }
  if (job.operation === "experiments.verify") {
    const groups = [
      ["内容有变化", result.modified],
      ["文件已丢失", result.missing],
      ["尚未登记", result.unregistered],
      ["实验元数据异常", result.bad_meta],
      ["尚无校验基线：请在编辑主机的文件资料中扫描目录", result.unverified],
    ];
    openDialog(
      "实验完整性检查",
      `<div class="alert ${result.healthy ? "success" : "warning"}">${result.healthy ? "文件校验通过，未发现变化、丢失或未登记文件。" : "发现需要核对的文件，请保留原始数据并检查以下结果。"}</div><div class="verify-grid"><div><strong>${result.checked}</strong><small>已检查文件</small></div><div><strong>${result.ok}</strong><small>内容一致</small></div><div><strong>${size(result.bytes)}</strong><small>已检查数据量</small></div></div>${groups
        .filter(([, items]) => items?.length)
        .map(
          ([title, items]) =>
            `<h3 class="section-title">${title} · ${items.length}</h3><ul class="result-list">${items.map((item) => `<li>${e(typeof item === "string" ? item : item.relpath)}</li>`).join("")}</ul>`,
        )
        .join("")}`,
      null,
      { wide: true, kicker: job.exp_id },
    );
  } else if (job.operation === "reports.export") {
    openDialog(
      "实验台账已生成",
      `<p class="prose">${e(result.name)}</p><div class="heading-actions"><a class="button primary" href="${e(result.url)}" download>${icon("download")}下载文件</a></div>`,
      null,
    );
  } else if (job.operation === "files.export") {
    openDialog(
      "文件打包已完成",
      `<p class="prose">${e(result.name)} · 共 ${result.count || 0} 个文件 · ${size(result.bytes || 0)}</p><div class="heading-actions"><a class="button primary" href="${e(result.url)}" download>${icon("download")}下载压缩包</a></div>`,
      null,
    );
  } else if (job.operation === "backup.create") {
    const stats = result.stats || {};
    const wsCount = (result.workspaces || []).length;
    const scopeMsg =
      result.scope === "vault" && result.selection === "custom"
        ? `已保存自选工作空间快照（${wsCount} 个工作空间：${(result.workspaces || []).map((w) => w.name).join("、")}），原始数据保持不变。`
        : result.scope === "vault"
          ? `已保存全库快照（覆盖 ${wsCount || 1} 个工作空间），原始数据保持不变。`
          : "已保存当前工作空间快照，原始数据保持不变。";
    openDialog(
      "备份已完成",
      `<div class="alert success">${e(scopeMsg)}</div><div class="verify-grid"><div><strong>${stats.files || 0}</strong><small>文件数量</small></div><div><strong>${size(stats.bytes_total || stats.bytes || 0)}</strong><small>数据总量</small></div><div><strong>${stats.new_objects || 0}</strong><small>新增备份对象</small></div></div><p class="field-hint">快照编号：${e(result.snapshot || "")} · 可在「备份与校验」中随时恢复。</p>`,
      null,
    );
  } else if (job.operation === "experiments.transfer") {
    showTransferResult(result);
  } else if (job.operation === "backup.restore") {
    showBackupRestore(result);
  } else if (job.operation === "backup.restore_inplace") {
    showBackupRestoreInplace(result);
  } else if (job.operation === "nas.sync") {
    showNASSyncResult(result);
  }
}
