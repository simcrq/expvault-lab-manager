"use strict";

function syncStatusHTML(data) {
  const settings = data.settings,
    status = data.status;
  const receiving = settings.mode === "lan-host";
  const runDisabled = !data.configured || !settings.enabled || status.running;
  const runAttributes = `${runDisabled ? "disabled" : ""}${receiving ? ' aria-describedby="sync-host-run-hint"' : ""}`;
  const mode =
    {
      folder: "共享目录中转",
      webdav: "WebDAV · 坚果云 / 其他服务",
      "lan-host": "局域网直连 · 接收电脑",
      "lan-client": "局域网直连 · 连接另一电脑",
    }[settings.mode] || "尚未配置";
  return `<header class="panel-header"><h2>本机同步状态</h2><span class="badge ${status.running ? "running" : settings.enabled ? "done" : "planned"}">${status.running ? "正在同步" : settings.enabled ? "自动同步已开启" : "同步未开启"}</span></header><div class="panel-body spaced"><dl class="metadata-list"><dt>方式</dt><dd>${e(mode)}</dd><dt>${receiving ? "上次本机处理完成" : "上次成功同步"}</dt><dd>${e(status.last_sync ? date(status.last_sync, true) : "尚未同步")}</dd><dt>同步范围</dt><dd>所有工作空间的实验资料（包括 PDF、文档与无扩展名文件）、步骤日志和测量记录</dd><dt>自动检查间隔</dt><dd>${settings.interval || 30} 秒（程序运行时）</dd><dt>媒体筛选</dt><dd>${settings.include_photos === false ? "跳过照片" : settings.photo_limit_mb ? `照片超过 ${e(settings.photo_limit_mb)} MB 跳过` : "包含照片，不限大小"} · ${settings.include_videos === false ? "跳过视频" : "包含视频"}</dd><dt>本轮跳过文件</dt><dd>${status.skipped_files || 0} 个</dd></dl>${status.error ? `<p class="sync-error" role="status">${e(status.error)}</p>` : ""}${status.retry_at ? `<p class="field-hint">下次云端重试：${e(date(new Date(status.retry_at * 1000).toISOString(), true))}；限流等待期间「立即同步」不会提前发送请求。</p>` : ""}<p class="field-hint">离线修改会保留在本机，连接恢复后重试。跳过的媒体不会因筛选而删除；历史备份、报告和设备配置各自保存。</p>${receiving ? '<p class="field-hint" id="sync-host-run-hint">发送电脑新导入的文件，请在发送电脑点击「立即同步」。本机会自动合并传来的文件。</p>' : ""}<div class="heading-actions">${button("sync-configure", data.configured ? "修改同步设置" : "配置同步", "edit", "", !data.configured)}${button("sync-run", receiving ? "发布本机改动" : "立即同步", "refresh", runAttributes, true)}${data.configured ? button(settings.enabled ? "sync-pause" : "sync-resume", settings.enabled ? "暂停同步" : "恢复自动同步", "activity") : ""}${receiving ? button("sync-pairing", "手动配对信息", "link", settings.enabled ? "" : "disabled") : ""}</div></div>`;
}
function syncConflictsHTML(data) {
  const labels = {
    meta: "记录",
    params: "参数",
    notes: "实验备注",
    steps: "步骤",
    journal_entries: "日志",
    measurement_groups: "仪器测量",
    runs: "测量组",
    files: "文件",
    name: "名称",
    model: "仪器型号",
    title: "实验标题",
    status: "实验状态",
    project: "课题",
  };
  return `<header class="panel-header"><h2>待处理冲突 <span class="section-count">${data.pending_count}</span></h2><span class="muted">双方版本保留</span></header>${
    data.conflicts.length
      ? `<div class="sync-conflict-list">${data.conflicts
          .map(
            (item) =>
              `<article class="sync-conflict"><div><strong>${scientificHTML(item.title)}</strong><p>${
                item.path
                  .slice(2)
                  .map((key) => e(labels[key] || key))
                  .join(" / ") || "工作空间信息"
              }</p><small>${item.kind === "file" ? "原文件的两个版本已保存为可见副本，可在文件资料中核对。" : "同一处内容有不同修改，请比较后选择保留版本。"}</small></div>${button("sync-resolve", "比较并处理", "edit", `data-id="${e(item.id)}"`)}</article>`,
          )
          .join(
            "",
          )}</div>${data.more_conflicts ? '<p class="field-hint">先显示前 100 条，处理后继续查看。</p>' : ""}`
      : '<div class="panel-body"><p class="prose muted">没有待处理冲突。不同字段与可确定的修改会自动合并。</p></div>'
  }`;
}
function syncConnectionHTML(data) {
  const info = data.connection || {};
  const states = {
    unconfigured: "尚未配置",
    unverified: "等待检查连接",
    checking: "正在检查连接",
    verified: "上次检查连接正常",
    listening: "本机正在接收连接",
    paused: "同步已暂停",
  };
  const peers = info.peers || [];
  return `<header class="panel-header"><h2>连接主机</h2>${icon("link")}</header><div class="panel-body spaced"><div class="sync-host"><span class="badge ${["verified", "listening"].includes(info.state) ? "done" : "planned"}">${e(states[info.state] || "等待检查连接")}</span><h3>${e(info.hostname || (info.mode === "lan-client" ? "远端同步电脑" : "选择同步主机"))}</h3><p class="mono sync-host-address">${e(info.address || "配置同步后显示主机地址或中转目录")}</p><p class="field-hint">本机：${e(info.local_hostname || "—")}${info.last_seen ? `<br>上次连接检查：${e(date(info.last_seen, true))}` : ""}</p></div>${info.mode === "lan-host" ? `<div class="sync-peer-list"><strong>最近通信的电脑</strong>${peers.length ? peers.map((peer) => `<article><div><strong>${e(peer.hostname)}</strong><p class="mono">${e(peer.address)}</p></div><span>${peer.recent ? "最近有通信" : "等待再次通信"}<small>${e(date(peer.last_seen, true))}</small></span></article>`).join("") : '<p class="field-hint">还没有已认证的电脑连接。请在发送电脑选择本机，收到请求后核对识别码并确认。</p>'}</div>` : ""}<p class="field-hint">直连按每轮通信检查状态，不是持续在线会话。共享目录模式显示中转路径，不推测另一台电脑是否在线。</p><details class="sync-help"><summary>校园网下如何连接</summary><p class="prose">WebDAV：两端填写同一坚果云或其他 WebDAV 目录，通过云端交换资料，无需校园网内互通。共享目录：两台电脑选择同一共享盘或网盘同步目录。直连：一台接收连接，另一台选择在线主机，接收电脑核对识别码后确认。校园网隔离时，可使用共享目录中转或允许互通的独立热点。</p></details></div>`;
}
function syncProgressHTML(data) {
  const progress = data.progress || { label: "等待同步" };
  const waitingForMerge = progress.phase === "received";
  const completeLabel = data.settings.mode === "lan-host" ? "本机处理完成" : "本轮完成";
  const active = data.status.running || progress.phase === "receiving" || waitingForMerge;
  const value =
    progress.percent == null
      ? active
        ? ""
        : 'value="0"'
      : `value="${progress.percent}"`;
  const count =
    progress.total_files == null
      ? ""
      : `${progress.done_files || 0} / ${progress.total_files} ${["upload", "download", "receiving", "received"].includes(progress.phase) ? "个文件" : "项"}`;
  const bytes =
    progress.bytes_total == null
      ? ""
      : `${size(progress.bytes_done || 0)} / ${size(progress.bytes_total)}`;
  const stage = waitingForMerge
    ? "等待合并"
    : progress.percent == null
      ? active ? "正在处理" : "等待下一轮"
      : progress.phase === "complete" ? completeLabel : `当前阶段 ${progress.percent}%`;
  return `<header class="panel-header"><h2>同步进度</h2><span class="muted">${stage}</span></header><div class="panel-body sync-progress"><div class="sync-progress-heading"><strong role="status">${e(progress.label)}</strong><span>${e([count, bytes].filter(Boolean).join(" · "))}</span></div><progress aria-label="同步进度" max="100" ${value}></progress>${progress.current_file ? `<p class="sync-current-file">${e(progress.current_file)}</p>` : ""}<p class="field-hint">百分比表示当前阶段进度。扫描、比较和校验阶段在总量确定前显示处理中；本机处理结束后显示「${completeLabel}」。</p></div>`;
}
const syncLogLevels = { info: "信息", warning: "提醒", error: "失败" };
function syncLogsHTML(logs) {
  return logs.items.length
    ? logs.items
        .map(
          (item) =>
            `<article class="sync-log-row"><time>${e(date(item.time, true))}</time><span class="badge ${item.level === "error" ? "aborted" : item.level === "warning" ? "planned" : "done"}">${e(syncLogLevels[item.level] || item.level)}</span><div><p>${e(item.message)}</p>${item.file ? `<small>${e(item.file)}</small>` : ""}</div></article>`,
        )
        .join("")
    : '<p class="prose muted">尚无同步日志。配置或开始同步后，会记录阶段、文件传输和处理结果。</p>';
}
async function downloadSyncLog() {
  const logs = await api("sync/logs?limit=1000");
  const text = [
    "实验管理系统 · 本机同步日志",
    `保留最近 ${logs.max_entries} 条；本次导出 ${logs.items.length} 条。`,
    "",
    ...logs.items
      .slice()
      .reverse()
      .map(
        (item) =>
          `${item.time}\t${syncLogLevels[item.level] || item.level}\t${item.message}${item.file ? "\t" + item.file : ""}`,
      ),
  ].join("\n");
  const url = URL.createObjectURL(
    new Blob(["\ufeff" + text], { type: "text/plain;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download =
    "实验同步日志-" + new Date().toISOString().slice(0, 10) + ".txt";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function syncPage() {
  const [data, nasSync] = await Promise.all([
    api("sync"),
    state.session?.local_controls && !state.session?.storage
      ? api("nas/sync/status").catch(() => null)
      : Promise.resolve(null),
  ]);
  if (data.nas)
    return (
      pageHeading("NAS", "直接读取 NAS", data.message) +
      '<section class="panel"><div class="panel-body"><p class="prose">各终端读取 NAS 上的同一份实验文件，无需复制成独立副本。请先确认系统共享已连接；其他电脑选择只读方式打开。</p></div></section>'
    );
  state.syncInfo = data;
  const requests = data.pairing_requests || [];
  const lastNas = nasSync?.last;
  const nasCard =
    state.session?.local_controls && !state.session?.storage
      ? `<section class="panel nas-sync-card"><header class="panel-header"><div><h2>同步到 NAS 实验库</h2><p class="field-hint">将本机的全部工作空间和实验同步到已挂载的 NAS 共享实验库，支持推送、双向合并或从 NAS 拉取。</p></div>${button("nas-sync-open", "同步到 NAS", "refresh", "", true)}</header><div class="panel-body">${lastNas ? `<p class="prose">上次同步：<strong>${e(date(lastNas.synced_at, true))}</strong> · 目标 <span class="mono">${e(lastNas.nas_root)}</span> · 推送 ${lastNas.experiments_pushed || 0} 个实验（${lastNas.files_copied_nas || 0} 文件），拉取 ${lastNas.experiments_pulled || 0} 个实验（${lastNas.files_copied_local || 0} 文件）。</p>` : `<p class="prose muted">尚未执行过本机到 NAS 同步。点击右上角「同步到 NAS」，选择挂载的 NAS 目录或已保存连接即可同步当前全部 ${(nasSync?.workspaces || []).length} 个工作空间。</p>`}</div></section>`
      : "";
  return (
    pageHeading(
      "SYNC & COLLABORATION",
      "双向自动同步",
      "支持本机同步到 NAS、共享目录、WebDAV 或局域网直连，让多台设备共享完整实验库。",
      button("sync-refresh", "刷新状态", "refresh"),
    ) +
    nasCard +
    `<section class="panel sync-progress-panel" id="sync-requests-panel" ${requests.length ? "" : "hidden"}>${syncRequestsHTML(data)}</section><section class="panel sync-progress-panel" id="sync-progress-panel">${syncProgressHTML(data)}</section><div class="sync-layout"><section class="panel" id="sync-status-panel">${syncStatusHTML(data)}</section><section class="panel" id="sync-connection-panel">${syncConnectionHTML(data)}</section></div><section class="panel sync-conflicts-panel" id="sync-conflicts-panel">${syncConflictsHTML(data)}</section><section class="panel sync-log-panel"><header class="panel-header"><h2>同步日志</h2>${button("sync-download-log", "下载同步日志", "download")}</header><p class="sync-log-hint field-hint">仅保存在本机，保留最近 1000 条；页面显示最新 50 条，下载可获取全部保留记录。</p><p class="sync-log-hint sync-error" id="sync-log-error" ${data.logs.error ? "" : "hidden"}>${e(data.logs.error)}</p><div class="panel-body sync-log-list" id="sync-log-list" data-latest="${data.logs.items[0]?.id || 0}">${syncLogsHTML(data.logs)}</div></section>`
  );
}
function syncRequestsHTML(data) {
  const requests = data.pairing_requests || [];
  if (!requests.length) return "";
  return `<header class="panel-header"><h2>待确认的配对</h2></header><div class="panel-body spaced"><p class="field-hint">请核对发送电脑上显示的 6 位识别码。确认后，该电脑可以访问本机的同步资料。</p><div class="sync-conflict-list">${requests.map((item) =>
    `<article class="sync-conflict"><div><strong>${e(item.hostname)}</strong><p>${e(item.address)} · 识别码 <strong class="mono sync-request-code">${e(item.code)}</strong></p></div><div class="toolbar-group">${button("reject-pairing", "拒绝", "close", `data-id="${e(item.id)}"`)}${button("approve-pairing", "确认配对", "check", `data-id="${e(item.id)}"`, true)}</div></article>`
  ).join("")}</div></div>`;
}
function syncAction(action, values = {}) {
  return api("sync/action", { method: "POST", body: JSON.stringify({ action, ...values }) });
}
async function openSyncSettings() {
  const [data, connectivity] = await Promise.all([api("sync"), api("connectivity")]);
  const settings = data.settings;
  const interfaces = [...connectivity.interfaces, { address: "127.0.0.1", name: "仅本机" }];
  let discovered = [];
  let pairing = null;
  let pairingGeneration = 0;
  const clearPairing = () => {
    pairingGeneration++;
    if (pairing) syncAction("cancel-pairing", { id: pairing.id }).catch(() => {});
    pairing = null;
  };
  const mode = settings.mode || "webdav";
  const modeOptions = [
    ["webdav", "WebDAV：坚果云 / 其他服务"],
    ["folder", "共享目录中转"],
    ["lan-host", "局域网直连：本机接收连接"],
    ["lan-client", "局域网直连：连接另一电脑"],
  ];
  openDialog(
    "配置双向自动同步",
    `<div class="form-grid sync-settings-form"><div class="form-field wide"><label for="sync-mode">同步方式</label><select id="sync-mode" name="mode">${modeOptions.map(([key, label]) => `<option value="${key}" ${mode === key ? "selected" : ""}>${label}</option>`).join("")}</select></div><div id="sync-mode-fields" class="wide"></div>${field("sync_interval", "自动检查间隔（秒）", settings.interval || 30, { type: "number" })}${field("sync_photo_limit", "照片大小上限（MB）", settings.photo_limit_mb || 0, { type: "number", hint: "超过此大小的照片跳过传输；0 表示不限，1 MB = 1024² 字节。" })}<label class="checkbox-label wide"><input type="checkbox" name="include_photos" ${settings.include_photos !== false ? "checked" : ""}>同步照片文件</label><label class="checkbox-label wide"><input type="checkbox" name="include_videos" ${settings.include_videos !== false ? "checked" : ""}>同步视频文件</label><p class="field-hint wide">照片和视频可分别选择。筛选同时作用于上传和下载，不会删除已有文件；关闭照片后，照片大小上限暂不生效。两台电脑分别设置各自的传输范围。</p></div>`,
    async (form) => {
      const dialog = state.dialog;
      const values = {
        mode: form.get("mode"),
        interval: Number(form.get("sync_interval")),
        photo_limit_mb: Number(form.get("sync_photo_limit")),
        include_photos: form.has("include_photos"),
        include_videos: form.has("include_videos"),
      };
      if (values.mode === "folder")
        values.folder = String(form.get("sync_folder") || "").trim();
      else if (values.mode === "webdav") {
        values.webdav_url = String(form.get("sync_webdav_url") || "").trim();
        values.webdav_username = String(form.get("sync_webdav_username") || "").trim();
        values.webdav_password = String(form.get("sync_webdav_password") || "");
        values.webdav_folder = String(form.get("sync_webdav_folder") || "").trim();
      } else if (values.mode === "lan-host") {
        values.host = String(form.get("sync_host") || "").trim();
        values.port = Number(form.get("sync_port"));
      } else {
        const raw = String(form.get("sync_pairing") || "").trim();
        if (raw) {
          try {
            values.pairing = JSON.parse(raw);
          } catch {
            throw new Error(
              "配对信息不是有效的 JSON，请完整复制另一台电脑显示的信息。",
            );
          }
        } else if (form.get("sync_peer")) {
          if (!pairing?.approved || pairing.url !== form.get("sync_peer"))
            throw new Error("请等待接收电脑确认配对，或重新选择在线主机。");
          values.pairing_request = pairing.id;
        } else if (settings.mode !== "lan-client") {
          throw new Error("请选择在线主机，或填写手动配对信息。");
        }
      }
      await api("sync/configure", {
        method: "POST",
        body: JSON.stringify(values),
      });
      if (state.dialog === dialog) closeDialog(true);
      toast("同步设置已保存，正在准备自动同步");
      await renderPage();
    },
    { wide: true, label: "保存并开启同步", kicker: "覆盖所有工作空间" },
  );
  state.dialog.cleanup = clearPairing;
  const pairWithHost = async () => {
    clearPairing();
    const generation = pairingGeneration;
    const status = $("sync-pairing-status");
    const peer = discovered.find((item) => item.url === $("sync-peer").value);
    status.textContent = "";
    if (!peer) return;
    if (!peer.approval) {
      status.textContent = "此主机需要手动配对。请展开下方的手动配对设置。";
      return;
    }
    status.textContent = "正在向接收电脑发送配对请求…";
    try {
      const attempt = await syncAction("request-pairing", { peer });
      if (generation !== pairingGeneration) {
        syncAction("cancel-pairing", { id: attempt.id }).catch(() => {});
        return;
      }
      pairing = { id: attempt.id, url: peer.url, approved: false };
      const code = `本机识别码 ${attempt.code}。`;
      status.textContent = code + "请在接收电脑的「自动同步」页面核对并确认配对。";
      while (generation === pairingGeneration) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (generation !== pairingGeneration) break;
        const { status: decision } = await syncAction("pairing-status", { id: attempt.id });
        if (generation !== pairingGeneration) break;
        if (decision === "pending") continue;
        pairing.approved = decision === "approved";
        status.textContent = pairing.approved
          ? code + "接收电脑已确认。核对两端识别码后，点击「保存并开启同步」。"
          : decision === "rejected"
            ? "接收电脑已拒绝配对。可重新选择主机发起请求。"
            : "配对请求已过期。可重新选择主机发起请求。";
        break;
      }
    } catch (error) {
      if (generation === pairingGeneration) {
        clearPairing();
        status.textContent = errorText(error);
      }
    }
  };
  const searchHosts = async () => {
    const select = $("sync-peer");
    const status = $("sync-search-status");
    const search = $("sync-search");
    search.disabled = true;
    status.textContent = "正在搜索局域网内的同步主机…";
    try {
      const data = await api("sync/action", {
        method: "POST",
        body: JSON.stringify({ action: "discover" }),
      });
      if (!select.isConnected) return;
      const previous = select.value;
      discovered = data.items;
      select.replaceChildren(new Option(settings.mode === "lan-client" ? "沿用当前连接" : "请选择在线主机", ""));
      for (const item of discovered)
        select.add(new Option(`${item.hostname || "同步主机"} · ${new URL(item.url).host}${item.approval ? "" : "（需手动配对）"}`, item.url));
      if (discovered.some((item) => item.url === previous)) select.value = previous;
      else if (previous) await pairWithHost();
      status.textContent = discovered.length
        ? `找到 ${discovered.length} 台在线主机。`
        : "未发现在线主机。请确认接收电脑已开启同步，并与本机处于同一局域网。";
    } catch (error) {
      if (select.isConnected) status.textContent = errorText(error);
    } finally {
      search.disabled = false;
    }
  };
  const fields = () => {
    clearPairing();
    const selected = $("sync-mode").value;
    $("sync-mode-fields").innerHTML =
      selected === "folder"
        ? field("sync_folder", "共享目录绝对路径", settings.folder || "", {
            required: true,
            wide: true,
            hint: "例如 Windows 的 Z:\\实验同步，Mac 的 /Volumes/共享盘/实验同步；不要选本机实验库内部。",
          })
        : selected === "webdav"
          ? `<div class="form-grid sync-webdav-fields">${field("sync_webdav_url", "WebDAV 服务地址", settings.webdav_url || "https://dav.jianguoyun.com/dav/", { type: "url", required: true, wide: true, hint: "坚果云使用上方默认地址；其他 WebDAV 服务须填写 HTTPS 地址。" })}${field("sync_webdav_username", "WebDAV 账号", settings.webdav_username || "", { required: true, hint: "坚果云填写账号邮箱。" })}${field("sync_webdav_password", "第三方应用密码", "", { type: "password", hint: settings.webdav_password_saved ? "已保存；地址和账号相同时留空沿用。更换账号或地址请重新填写。" : "在坚果云「账户信息 → 安全选项 → 第三方应用管理」生成，请勿填写登录密码。" })}${field("sync_webdav_folder", "云端同步目录", settings.webdav_folder || "ExpVault", { required: true, wide: true, hint: "两台电脑填写同一专用目录，例如 ExpVault 或 科研/实验同步；程序在其中保存同步历史。" })}<p class="field-hint wide">无需安装坚果云客户端。应用密码保存在本机，不进入同步资料或日志。坚果云默认每 300 秒检查，保存连接与首次同步可能需要等待。</p></div>`
        : selected === "lan-host"
          ? `<div class="form-grid"><div class="form-field"><label for="sync-host">本机网卡 IPv4 地址 *</label><select id="sync-host" name="sync_host" required aria-describedby="sync-host-hint"><option value="">请选择网卡</option>${interfaces.map((item) => `<option value="${e(item.address)}" ${item.address === (settings.host || connectivity.interfaces[0]?.address) ? "selected" : ""}>${e(item.name)} · ${e(item.address)}</option>`).join("")}</select><p class="field-hint" id="sync-host-hint">请选择两台电脑可以互通的网卡，例如 Wi-Fi、有线或热点网卡。</p></div>${field("sync_port", "直连服务端口", settings.port || 8766, { type: "number", required: true })}</div>`
          : `<div class="form-grid"><div class="form-field"><label for="sync-peer">在线同步主机</label><select id="sync-peer" name="sync_peer" aria-describedby="sync-search-status sync-pairing-status"><option value="">请选择在线主机</option></select></div><div><button type="button" id="sync-search" class="button">${icon("refresh")}重新搜索</button><p class="field-hint" id="sync-search-status" role="status"></p></div><p class="field-hint wide" id="sync-pairing-status" role="status"></p></div><details class="sync-help"><summary>手动配对</summary>${field("sync_pairing", "另一台电脑的配对信息", "", {
              type: "textarea",
              wide: true,
              hint:
                settings.mode === "lan-client"
                  ? `当前连接 ${settings.peer_url}。可选择沿用当前连接。`
                  : "支持旧版本电脑，或局域网广播不可用时使用。请复制接收电脑显示的完整配对信息。",
            })}</details>`;
    if (selected === "lan-client") {
      discovered = [];
      $("sync-search").addEventListener("click", searchHosts);
      $("sync-peer").addEventListener("change", pairWithHost);
      searchHosts();
    }
    const interval = $("field-sync_interval");
    interval.min = selected === "webdav" ? 60 : 5;
    if (selected === "webdav" && Number(interval.value) < 60)
      interval.value = 300;
    const password = $("field-sync_webdav_password");
    if (password) password.autocomplete = "new-password";
  };
  $("sync-mode").addEventListener("change", fields);
  fields();
  $("field-sync_interval").max = 3600;
  $("field-sync_photo_limit").min = 0;
  $("field-sync_photo_limit").step = "any";
}
async function openSyncConflict(id) {
  const data = await api("sync");
  const item = data.conflicts.find((value) => value.id === id);
  if (!item) throw new Error("冲突已变化，请刷新同步状态后再处理");
  const choice = (text) => {
    try {
      const value = JSON.parse(text);
      return typeof value === "string"
        ? value
        : JSON.stringify(
            value,
            (key, value) =>
              ["sync_id", "id"].includes(key) ? undefined : value,
            2,
          );
    } catch {
      return text;
    }
  };
  openDialog(
    "比较并处理冲突",
    `<p class="prose">${scientificHTML(item.title)} · ${e(item.path.at(-1))}</p><p class="field-hint">选择实验记录中要使用的版本。同步目录保留历史版本；文件冲突的副本仍可在文件资料中查看。</p><div class="sync-choice-grid">${item.choices.map((value, index) => `<label class="sync-choice"><span><input type="radio" name="choice" value="${index}" required>使用版本${index === 0 ? "一" : "二"}</span><pre>${e(choice(value))}</pre></label>`).join("")}</div><label class="checkbox-label"><input type="radio" name="choice" value="2" required>保留当前最新内容，仅将这条旧冲突标记为已处理</label>`,
    async (form) => {
      await api("sync/action", {
        method: "POST",
        body: JSON.stringify({
          action: "resolve",
          id,
          choice: Number(form.get("choice")),
        }),
      });
      closeDialog(true);
      toast("已提交处理，合并后将自动同步到另一台电脑");
      await renderPage();
    },
    { wide: true, label: "确认处理", kicker: "保留完整历史" },
  );
}
let syncRefreshInFlight = false;
const syncPanelMarkup = new WeakMap();
function updateSyncPanel(id, render, data) {
  const panel = $(id);
  // Polling should retain scroll anchors and any controls the reader is using.
  const markup = render(data);
  if (syncPanelMarkup.get(panel) === markup) return;
  const active = document.activeElement;
  const action = panel.contains(active) && active.dataset.action;
  const helpFocused = active === panel.querySelector("summary");
  const helpOpen = panel.querySelector("details")?.open;
  panel.innerHTML = markup;
  if (helpOpen) panel.querySelector("details")?.setAttribute("open", "");
  if (helpFocused) panel.querySelector("summary")?.focus({ preventScroll: true });
  if (action)
    [...panel.querySelectorAll("[data-action]")].find((node) =>
      node.dataset.action === action && node.dataset.id === active.dataset.id
    )?.focus({ preventScroll: true });
  syncPanelMarkup.set(panel, markup);
}
async function refreshSync() {
  if (syncRefreshInFlight) return;
  syncRefreshInFlight = true;
  try {
    const data = await api("sync");
    if (data.nas) return;
    const requests = data.pairing_requests || [];
    const previous = state.syncInfo?.pairing_requests || [];
    if (requests.some((item) => !previous.some((old) => old.id === item.id)))
      $("page-status").textContent = "收到新的同步配对请求";
    state.syncInfo = data;
    const count = $("sync-pending-count");
    if (count) {
      const total = data.pending_count + requests.length;
      count.textContent = total;
      count.hidden = !total;
    }
    if (state.view === "sync" && !state.dialog && $("sync-status-panel")) {
      $("sync-requests-panel").hidden = !requests.length;
      updateSyncPanel("sync-requests-panel", syncRequestsHTML, data);
      updateSyncPanel("sync-status-panel", syncStatusHTML, data);
      updateSyncPanel("sync-conflicts-panel", syncConflictsHTML, data);
      updateSyncPanel("sync-connection-panel", syncConnectionHTML, data);
      updateSyncPanel("sync-progress-panel", syncProgressHTML, data);
      const logs = $("sync-log-list");
      const latest = String(data.logs.items[0]?.id || 0);
      const selection = window.getSelection();
      if (
        logs.dataset.latest !== latest &&
        !(
          selection &&
          !selection.isCollapsed &&
          logs.contains(selection.anchorNode)
        )
      ) {
        const previousTop = logs.scrollTop,
          previousHeight = logs.scrollHeight;
        logs.innerHTML = syncLogsHTML(data.logs);
        logs.dataset.latest = latest;
        if (previousTop > 30)
          logs.scrollTop = previousTop + logs.scrollHeight - previousHeight;
      }
      $("sync-log-error").textContent = data.logs.error;
      $("sync-log-error").hidden = !data.logs.error;
    }
  } finally {
    syncRefreshInFlight = false;
  }
}
let syncTick = 0;
setInterval(() => {
  syncTick++;
  if (
    state.session &&
    !document.hidden &&
    ["127.0.0.1", "localhost"].includes(location.hostname) &&
    (state.view === "sync" || syncTick % 3 === 0)
  )
    refreshSync().catch(() => {});
}, 1000);
