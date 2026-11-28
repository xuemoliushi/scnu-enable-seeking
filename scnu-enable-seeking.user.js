// ==UserScript==
// @name         砺儒云 TCPlayer 连续播放与倍速计时
// @namespace    local.scnu.enable-seeking
// @version      1.6.0
// @description  独立视频面板、播完连播、意外暂停恢复与上报诊断；对任意校本部署域名与常见视频模块生效。
// @homepageURL   https://github.com/xuemoliushi/scnu-enable-seeking
// @supportURL    https://github.com/xuemoliushi/scnu-enable-seeking/issues
// @downloadURL   https://raw.githubusercontent.com/xuemoliushi/scnu-enable-seeking/main/scnu-enable-seeking.user.js
// @updateURL     https://raw.githubusercontent.com/xuemoliushi/scnu-enable-seeking/main/scnu-enable-seeking.user.js
// @match        *://*/mod/fsresource/*
// @match        *://*/mod/*/view.php*
// @match        *://*/course/view.php*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';
  const instanceKey = Symbol.for('local.scnu.controls.v1_3');
  if (window[instanceKey]) return;
  window[instanceKey] = true;
  const playlistSetting = 'scnu.controls.autoNext.v1';
  const playlistHandoff = 'scnu.controls.nextHandoff.v1';
  const confirmationSetting = 'scnu.controls.confirmation.v1';
  // 不同校本部署的上报方法名可能是 mod_fsresource_set_time / mod_video_set_time 等，按后缀识别。
  const setTimeMethod = /^mod_[a-z0-9_]+_set_time$/;
  let timerTickMs = 250;
  let autoNextPreference = false;
  try { autoNextPreference = window.sessionStorage.getItem(playlistSetting) === 'true'; } catch {}
  let confirmationRestorePending = false;
  try { confirmationRestorePending = window.sessionStorage.getItem(confirmationSetting) === 'true'; } catch {}
  const flags = { timing: false, confirmation: false, autoResume: true, autoNext: autoNextPreference };
  const snapshots = new Map();
  const played = new WeakSet();
  const watched = new WeakSet();
  const ajaxLibraries = new Set();
  const observedRequests = new WeakSet();
  const completedRequests = new WeakSet();
  const activeRequests = new Set();
  const requestMeta = new WeakMap();
  const uploadHistory = [];
  let lastServerSeconds = null;
  let lastConfirmedIndex = 0;
  let observedInstance = null;
  let watchStartedAt = 0;
  const diagnostic = {
    tickCount: 0, lastTickAt: null, gatePassed: null, pendingMs: null, uploadTimerPresent: null,
    sendCount: 0, lastSentAt: null, sentSeconds: null, httpStatus: null,
    responseAt: null, accepted: null, serverSeconds: null, serverProgress: null, warningCode: null,
    warningIsAdvisory: false,
    displayRepairCount: 0, pageProgress: null, pageSeconds: null,
    progressElementCount: 0, secondsElementCount: 0,
    sdkPlaybackRate: null, configuredUploadIntervalMs: null,
    uploadCallCount: 0, lastUploadCallAt: null, lastUploadPendingMs: null,
    periodicRecoveryCount: 0, periodicRecoveryAt: null, periodicRecoveryError: null,
    creditedSeconds: null, creditStatus: 'unknown', unchangedResponseCount: 0,
    autoResumeAttempts: 0, autoResumeSuccesses: 0, autoResumeReason: '等待首次播放',
    lastAutoResumeAt: null, lastAutoResumeError: null,
    autoNextState: 'idle', autoNextReason: '等待视频播完',
    blockingNotice: null,
    autoNextLookupRetries: 0, autoNextStartAttempts: 0, autoNextMutedFallback: false,
    autoNextDirectorySource: null, autoNextInlineItemsSkipped: 0,
  };
  let video = null, installed = false, dragging = false;
  const VERSION = '1.6.0';
  const host = document.createElement('div');
  host.id = 'scnu-video-controls-v16';
  host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647';
  const root = host.attachShadow({mode:'open'});
  root.innerHTML = `<style>
    section{width:300px;max-width:calc(100vw - 32px);max-height:80vh;overflow:auto;padding:14px;background:#fff;color:#17212b;border:1px solid #ccd5df;border-radius:10px;box-shadow:0 4px 24px #0002;font:14px/1.6 system-ui,sans-serif}
    input[type=range]{width:100%}label{display:block;margin-top:8px}small{color:#526272}select{margin-left:8px}p{margin:8px 0;overflow-wrap:anywhere}
    textarea{width:100%;height:130px;box-sizing:border-box}button{margin-top:6px}
    #badge{display:flex;align-items:center;gap:6px;max-width:calc(100vw - 32px);padding:8px 12px;border:1px solid #ccd5df;border-radius:999px;background:#fff;color:#17212b;box-shadow:0 4px 16px #0003;font:13px/1.4 system-ui,sans-serif;cursor:pointer}
    #badge[hidden]{display:none}
    </style><section id="panel"><strong id="panelTitle" title="按住这里可拖动面板，避免挡住播放器按钮">视频控制 · 1.6.0 ⠿</strong>
    <p id="status" role="status">等待原播放器加载……</p>
    <small id="env">环境检查中……</small>
    <input id="seek" type="range" min="0" max="1" step="0.1" value="0" aria-label="视频进度" disabled>
    <span id="position">--:-- / --:--</span>
    <label>播放速度<select id="rate" aria-label="播放速度" disabled>
    <option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option><option value="3">3×</option><option value="4">4×</option></select></label>
    <label><input id="autoResume" type="checkbox" checked>意外暂停后尝试继续播放</label>
    <p><small id="autoResumeStatus">等待首次播放</small></p>
    <label><input id="autoNext" type="checkbox">播完自动播放下一视频</label>
    <p><small>连播开启一次后自动切换；有声自动播放被拦截时尝试静音播放。观看确认仍需本人完成。</small></p>
    <small id="autoNextStatus">未开启连播</small><br>
    <button id="stopPlaylist" type="button" hidden>停止连播</button>
    <button id="retryPlaylist" type="button">重新检查连播</button>
    <label><input id="timing" type="checkbox" disabled>按倍速累计观看时长</label>
    <label><input id="confirmation" type="checkbox" disabled>跳过前端按住确认</label>
    <p><small>先用网页按钮播放。暂停恢复默认开启；倍速计时默认关闭；跳过确认会在同一标签页记住选择。手动暂停、观看确认或网站提示停止时不会自动恢复。</small></p>
    <p id="message" role="status"></p>
    <small id="diagnostic">等待计时与上报诊断……</small><br>
    <button id="report" type="button">生成脱敏诊断</button>
    <textarea id="reportText" aria-label="脱敏诊断报告" readonly hidden></textarea></section>
    <button id="badge" type="button" hidden title="脚本已在这个页面运行。点开查看原因">🎬 视频助手 ${VERSION} · 本页没找到视频</button>`;
  (document.body || document.documentElement).appendChild(host);
  const el = id => root.getElementById(id);
  el('confirmation').checked = confirmationRestorePending;
  // 面板可拖动：固定右下角会盖住播放器控件与网站自己的按钮。
  (() => {
    const handle = el('panelTitle');
    let drag = null;
    handle.addEventListener('pointerdown', event => {
      const rect = host.getBoundingClientRect();
      drag = { x: event.clientX, y: event.clientY, right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.bottom };
      try { handle.setPointerCapture(event.pointerId); } catch {}
      event.preventDefault();
    });
    handle.addEventListener('pointermove', event => {
      if (!drag) return;
      host.style.right = `${Math.max(0, Math.round(drag.right - (event.clientX - drag.x)))}px`;
      host.style.bottom = `${Math.max(0, Math.round(drag.bottom - (event.clientY - drag.y)))}px`;
      host.style.top = 'auto';
    });
    const stop = () => { drag = null; };
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  })();
  const clock = t => `${Math.floor(t/60)}:${String(Math.floor(t%60)).padStart(2,'0')}`;
  const message = text => { el('message').textContent = text; };
  // 这页没视频时收成小胶囊：既能证明"脚本已经在这个页面跑起来了"，又不挡页面。
  let noVideoSince = Date.now(), badgeOpened = false;
  el('badge').addEventListener('click', () => { badgeOpened = true; update(); });
  function applyView(hasVideo) {
    if (hasVideo) { noVideoSince = 0; badgeOpened = false; }
    else if (!noVideoSince) noVideoSince = Date.now();
    // 播放器还在加载时先显示面板（里面是"等待加载"），2 秒后仍无视频才收成胶囊。
    const settled = hasVideo || Date.now() - noVideoSince > 2000;
    const showBadge = settled && !hasVideo && !badgeOpened;
    el('panel').hidden = showBadge;
    el('badge').hidden = !showBadge;
    if (showBadge) el('badge').textContent = `🎬 视频助手 ${VERSION} · 本页没找到视频`;
  }

  function finite(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  function otherVideoNotice(text) {
    // 只识别原播放器在 status=true 时展示的“其他视频将暂停”通知。
    return /^禁止同时观看多个视频[，,。；;：:]*其他视频[【\[].+[】\]]将暂停[。！!×✕]*$/.test(String(text || '').replace(/\s+/g, ''));
  }
  function blockingUploadResult() {
    // 只有网站明确拒绝（status=false、非建议性警告）或 4xx 才阻塞播放辅助；
    // 网络错误、超时、5xx 只提示，不能因此把连播与暂停恢复一起卡死。
    return diagnostic.accepted === false || (diagnostic.warningCode && !diagnostic.warningIsAdvisory) ||
      (diagnostic.httpStatus !== null && diagnostic.httpStatus >= 400 && diagnostic.httpStatus < 500);
  }
  function pruneActiveRequests() {
    // ajaxSend 之后若请求被中断（切页、断网、播放器重载），complete 可能不再触发；
    // 不用时间兜底会让 activeRequests 永久非空，连播与暂停恢复从此一直“观察暂停原因”。
    const now = Date.now();
    for (const xhr of [...activeRequests]) {
      const record = requestMeta.get(xhr);
      if (!record || !record.sentAt || now - record.sentAt > 120000) activeRequests.delete(xhr);
    }
  }
  function findVideo() {
    // 播放器容器 id 由站点自己的 main.js 决定，不同版本可能不同：
    // 先按已知 id，再退回“最大且已连通的 video”，避免换版本后整个面板失效。
    const known = document.getElementById('fsplayer-container-id_html5_api') ||
      document.querySelector('#fsplayer-container-id video');
    if (known) return known;
    const all = [...document.querySelectorAll('video')].filter(node => node.isConnected !== false);
    if (!all.length) return null;
    all.sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight) ||
      (Number(b.duration) || 0) - (Number(a.duration) || 0));
    return all[0];
  }
  function uploadItem(settings) {
    try {
      const data = typeof settings.data === 'string' ? JSON.parse(settings.data) : settings.data;
      return Array.isArray(data) ? data.find(item => item && typeof item.methodname === 'string' && setTimeMethod.test(item.methodname)) : null;
    } catch { return null; }
  }
  function readPageRecords() {
    const progressNodes = document.querySelectorAll('.num-bfjd span');
    const secondsNodes = document.querySelectorAll('.num-gksc span');
    diagnostic.progressElementCount = progressNodes.length;
    diagnostic.secondsElementCount = secondsNodes.length;
    diagnostic.pageProgress = progressNodes.length ? finite(progressNodes[0].textContent.trim().replace(/%$/, '')) : null;
    diagnostic.pageSeconds = secondsNodes.length ? finite(secondsNodes[0].textContent.trim()) : null;
    if (lastServerSeconds === null && diagnostic.pageSeconds !== null) lastServerSeconds = diagnostic.pageSeconds;
    return { progressNodes, secondsNodes };
  }
  function syncConfirmedDisplay() {
    // 只使用成功响应中服务器返回的数值；不以本地计时填充页面学习记录。
    if (diagnostic.accepted !== true || diagnostic.httpStatus < 200 || diagnostic.httpStatus >= 300) return;
    const { progressNodes, secondsNodes } = readPageRecords();
    let changed = false;
    if (diagnostic.serverProgress !== null && diagnostic.serverProgress >= 0 && diagnostic.serverProgress <= 100) {
      for (const node of progressNodes) {
        if (finite(node.textContent.trim().replace(/%$/, '')) !== diagnostic.serverProgress) {
          node.textContent = String(diagnostic.serverProgress);
          changed = true;
        }
      }
    }
    if (diagnostic.serverSeconds !== null && diagnostic.serverSeconds >= 0) {
      for (const node of secondsNodes) {
        if (finite(node.textContent.trim()) !== diagnostic.serverSeconds) {
          node.textContent = String(diagnostic.serverSeconds);
          changed = true;
        }
      }
    }
    if (changed) diagnostic.displayRepairCount += 1;
    readPageRecords();
  }
  function observeUploads() {
    // 订阅 jQuery 的全局事件，不包装 ajax/fetch，不改请求参数或响应。
    for (const jq of [window.jQuery, window.$]) {
      if (typeof jq !== 'function' || !jq.fn || !jq.fn.jquery || ajaxLibraries.has(jq)) continue;
      const target = jq(document);
      if (!target || typeof target.on !== 'function') continue;
      target.on('ajaxSend.scnuDiagnosticsV131', (_event, xhr, settings) => {
        const item = uploadItem(settings);
        if (!item || observedRequests.has(xhr)) return;
        observedRequests.add(xhr);
        activeRequests.add(xhr);
        diagnostic.sendCount += 1;
        diagnostic.lastSentAt = Date.now();
        diagnostic.sentSeconds = finite(item.args && item.args.time);
        diagnostic.httpStatus = null;
        diagnostic.accepted = null;
        diagnostic.warningCode = null;
        diagnostic.warningIsAdvisory = false;
        diagnostic.creditedSeconds = null;
        diagnostic.creditStatus = 'pending';
        const record = {
          index: diagnostic.sendCount, sentAt: diagnostic.lastSentAt,
          sentSeconds: diagnostic.sentSeconds, sentProgress: finite(item.args && item.args.progress),
          playbackRate: video ? finite(video.playbackRate) : null,
          videoPaused: video ? video.paused : null,
          timingEnabled: flags.timing, confirmationSkipped: flags.confirmation,
          httpStatus: null, accepted: null, serverSeconds: null, serverDeltaSeconds: null,
          creditedSeconds: null, creditStatus: 'unknown',
        };
        requestMeta.set(xhr, record);
        uploadHistory.push(record);
        if (uploadHistory.length > 8) uploadHistory.shift();
      });
      target.on('ajaxComplete.scnuDiagnosticsV131', (_event, xhr, settings) => {
        if (!uploadItem(settings) || completedRequests.has(xhr)) return;
        completedRequests.add(xhr);
        activeRequests.delete(xhr);
        diagnostic.httpStatus = finite(xhr.status);
        diagnostic.responseAt = Date.now();
        diagnostic.accepted = null;
        diagnostic.serverSeconds = null;
        diagnostic.serverProgress = null;
        diagnostic.creditedSeconds = null;
        diagnostic.creditStatus = 'unknown';
        diagnostic.warningCode = null;
        diagnostic.warningIsAdvisory = false;
        try {
          const response = xhr.responseJSON || JSON.parse(xhr.responseText);
          const result = Array.isArray(response) ? response[0] : null;
          const data = result && result.data;
          if (data && typeof data.status === 'boolean') diagnostic.accepted = data.status;
          else if (data && [0, 1, '0', '1'].includes(data.status)) diagnostic.accepted = Number(data.status) === 1;
          diagnostic.serverSeconds = finite(data && data.totaltime);
          diagnostic.serverProgress = finite(data && data.progress);
          const warning = data && Array.isArray(data.warnings) && data.warnings[0];
          const code = (warning && warning.warningcode) || (result && result.error && 'service_exception');
          diagnostic.warningCode = typeof code === 'string' && /^[\w.-]{1,60}$/.test(code) ? code : null;
          diagnostic.warningIsAdvisory = diagnostic.accepted === true &&
            diagnostic.httpStatus >= 200 && diagnostic.httpStatus < 300 &&
            diagnostic.warningCode === 'tostop' && otherVideoNotice(warning.message);
        } catch { /* 不记录原始响应，避免暴露会话或个人信息。 */ }
        if (blockingUploadResult()) {
          holdResume('上报异常或网站要求停止，请手动处理');
        }
        const record = requestMeta.get(xhr);
        if (record) {
          Object.assign(record, {
            responseAt: diagnostic.responseAt, httpStatus: diagnostic.httpStatus,
            accepted: diagnostic.accepted, serverSeconds: diagnostic.serverSeconds,
            serverProgress: diagnostic.serverProgress,
          });
          if (record.accepted === true && record.httpStatus >= 200 && record.httpStatus < 300 &&
              record.serverSeconds !== null && record.index > lastConfirmedIndex) {
            record.serverDeltaSeconds = lastServerSeconds === null ? null : record.serverSeconds - lastServerSeconds;
            // 接口成功不等于观看时长入账。差值仅为两次响应之间观察到的变化，不能证明只由本次请求引起。
            record.creditedSeconds = record.serverDeltaSeconds;
            const delta = record.serverDeltaSeconds;
            record.creditStatus = delta === null ? 'unknown' : delta < 0 ? 'baseline_reset' :
              delta === 0 && record.sentSeconds > 0 ? 'unchanged' :
              delta < record.sentSeconds ? 'partial' : delta === record.sentSeconds ? 'matched' : 'greater_than_sent';
            diagnostic.creditedSeconds = delta;
            diagnostic.creditStatus = record.creditStatus;
            diagnostic.unchangedResponseCount = record.creditStatus === 'unchanged' ? diagnostic.unchangedResponseCount + 1 : 0;
            lastServerSeconds = record.serverSeconds;
            lastConfirmedIndex = record.index;
          }
        }
        syncConfirmedDisplay();
      });
      ajaxLibraries.add(jq);
    }
  }
  el('report').addEventListener('click', () => {
    readPageRecords();
    el('reportText').hidden = false;
    el('reportText').value = JSON.stringify({
      version: VERSION, flags: { ...flags },
      video: video ? { currentTime: finite(video.currentTime), playbackRate: finite(video.playbackRate),
        paused: video.paused, readyState: video.readyState, networkState: video.networkState,
        duration: finite(video.duration), ended: video.ended, seeking: video.seeking,
        errorCode: video.error ? video.error.code : null } : null,
      diagnostic: { ...diagnostic }, uploadHistory: uploadHistory.map(item => ({ ...item })),
      uploadObserverAttached: ajaxLibraries.size > 0,
    }, null, 2);
  });

  // 暂停事件本身无法说明原因：记录用户操作，并在恢复前重新检查网页提示与上报结果。
  const resumeStates = new WeakMap();
  function resumeState(media) {
    let state = resumeStates.get(media);
    if (!state) {
      state = { wantsPlay: !media.paused, pauseAt: null, attempts: [], inFlight: false, generation: 0 };
      resumeStates.set(media, state);
      media.addEventListener('playing', () => {
        state.wantsPlay = true;
        state.pauseAt = null;
        diagnostic.autoResumeReason = '播放中';
      });
      media.addEventListener('pause', () => { state.pauseAt = Date.now(); });
      for (const event of ['ended', 'error', 'emptied']) media.addEventListener(event, () => {
        state.wantsPlay = false;
        state.pauseAt = null;
        state.generation += 1;
      });
    }
    return state;
  }
  function holdResume(reason) {
    if (video) {
      const state = resumeState(video);
      state.wantsPlay = false;
      state.pauseAt = null;
      state.generation += 1;
    }
    diagnostic.autoResumeReason = reason;
  }
  function onPlaybackIntent(event) {
    if (!event.isTrusted || !video) return;
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    if (event.type === 'keydown') {
      if (target.closest('input,textarea,select,[contenteditable="true"]') ||
          (![' ', 'Spacebar', 'k', 'K', 'MediaPlayPause', 'MediaPause'].includes(event.key) &&
           !(event.key === 'Enter' && target.closest('#fsplayer-container-id button, .video-js button, .video-js .vjs-control')))) return;
    } else if (!target.closest('#fsplayer-container-id, .video-js, [id^="fsplayer"]')) return;
    if (!video.paused) holdResume('检测到播放器操作；若为手动暂停，等待手动播放');
  }
  document.addEventListener('pointerdown', onPlaybackIntent, true);
  document.addEventListener('keydown', onPlaybackIntent, true);
  window.addEventListener('pagehide', () => holdResume('页面正在关闭'), true);
  function visibleNotice(node) {
    if (node.hidden || node.closest?.('[hidden],[inert],[aria-hidden="true"],.vjs-hidden')) return false;
    if (!node.getClientRects().length) return false;
    // 某些播放器保留了有布局尺寸的隐藏模态层；只检查尺寸会把它误认为可见弹窗。
    if (typeof node.checkVisibility === 'function' &&
        !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
    }
    return true;
  }
  function resumeBlockReason(media, allowEnded = false) {
    diagnostic.blockingNotice = null;
    // 此开关冲突只针对暂停恢复；连播仍单独检查实际弹窗、媒体错误与服务器提示。
    if (!allowEnded && flags.confirmation) return '请先关闭跳过确认，再使用暂停恢复';
    if (!allowEnded && (media.ended || (Number.isFinite(media.duration) && media.currentTime >= media.duration - 0.25))) return '视频已结束';
    if (media.error || media.isConnected === false) return '播放器错误或已移除';
    const challenge = document.querySelector('[id^="anti-bot-"]');
    if (challenge && visibleNotice(challenge)) return '等待本人完成观看确认';
    if (blockingUploadResult()) return '上报异常或网站要求停止，请手动处理';
    const prompts = document.querySelectorAll('.alert-warning,.alert-danger,[role="alertdialog"],[aria-modal="true"]');
    const prompt = [...prompts].find(node => {
      if (!visibleNotice(node)) return false;
      // 不关闭通知；仅在当前上报成功时，按原播放器的语义继续当前视频。
      const otherVideoAdvisory = diagnostic.accepted === true &&
        diagnostic.httpStatus >= 200 && diagnostic.httpStatus < 300 &&
        node.matches?.('.alert-warning') && node.closest?.('#user-notifications') &&
        otherVideoNotice(node.textContent);
      if (otherVideoAdvisory) return false;
      // 课程目录抽屉属于普通导航，不能因其采用模态布局而阻止连播。
      const courseDrawer = node.matches?.('[aria-modal="true"]') &&
        node.matches?.('#theme_boost-drawers-courseindex,.drawer-left,[data-region="drawer"]') &&
        node.querySelector?.('#courseindex,#courseindex-content,.courseindex,[data-region="courseindex"]') &&
        !node.matches?.('.alert-warning,.alert-danger,[role="alertdialog"]');
      return !courseDrawer;
    });
    if (prompt) {
      const text = String(prompt.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      diagnostic.blockingNotice = text || '可见的警告或模态窗口（无文字）';
      return `网站提示：${diagnostic.blockingNotice}`;
    }
    if (observedInstance && (observedInstance.showMessage || observedInstance.antiBot?.challengeOpen)) return '网站要求停止或完成确认';
    return null;
  }
  function recoverUnexpectedPause() {
    if (!video) return;
    const media = video, state = resumeState(media);
    const show = reason => {
      diagnostic.autoResumeReason = reason;
      el('autoResumeStatus').textContent = `暂停恢复：${reason}；已尝试 ${diagnostic.autoResumeAttempts} 次，成功 ${diagnostic.autoResumeSuccesses} 次。`;
    };
    if (!flags.autoResume) { show('已关闭'); return; }
    const blocked = resumeBlockReason(media);
    if (blocked) { holdResume(blocked); show(blocked); return; }
    if (!media.paused) { show('播放中'); return; }
    if (!state.wantsPlay) { show('等待手动播放'); return; }
    if (state.pauseAt === null) state.pauseAt = Date.now();
    // 延迟检查，让原播放器的暂停上报、弹窗和错误处理先完成。
    if (Date.now() - state.pauseAt < 1800 || activeRequests.size) { show('观察暂停原因'); return; }
    if (document.visibilityState !== 'visible') { show('页面不可见，暂不恢复'); return; }
    if (media.readyState < 2 || media.seeking) { show('等待缓冲或跳转结束'); return; }
    if (state.inFlight) return;
    state.attempts = state.attempts.filter(time => Date.now() - time < 60000);
    if (state.attempts.length >= 3) { holdResume('一分钟内已重试3次，请手动检查'); show(diagnostic.autoResumeReason); return; }
    if (state.attempts.length && Date.now() - state.attempts[state.attempts.length - 1] < 5000) { show('等待重试间隔'); return; }
    const generation = state.generation;
    state.inFlight = true;
    state.attempts.push(Date.now());
    diagnostic.autoResumeAttempts += 1;
    diagnostic.lastAutoResumeAt = Date.now();
    diagnostic.lastAutoResumeError = null;
    show('尝试恢复播放');
    let result;
    try { result = media.play(); }
    catch (error) { result = Promise.reject(error); }
    Promise.resolve(result).then(() => {
      if (generation !== state.generation || !flags.autoResume) return;
      if (!media.paused) diagnostic.autoResumeSuccesses += 1;
    }).catch(error => {
      if (generation !== state.generation) return;
      diagnostic.lastAutoResumeError = error && error.name ? error.name : 'PlaybackError';
      holdResume('浏览器未允许恢复，请点击网页播放按钮');
    }).finally(() => { state.inFlight = false; });
  }
  el('autoResume').addEventListener('change', () => {
    flags.autoResume = el('autoResume').checked;
    holdResume(flags.autoResume ? '已开启；请先手动播放' : '已关闭');
  });

  // 连播只使用页面实际提供的活动顺序，不推算活动ID，不跳过测验或受限活动。
  let playlistGeneration = 0, nextEndedAt = null, nextSource = null, nextBusy = false, nextDestination = null;
  let nextDueAt = null, arrival = null, arrivalTried = false;
  let lookupFailures = 0, lookupRetryAt = 0, arrivalRetryAt = 0;
  const nextStatus = (state, reason) => {
    diagnostic.autoNextState = state;
    diagnostic.autoNextReason = reason;
    el('autoNextStatus').textContent = reason;
  };
  try {
    arrival = JSON.parse(window.sessionStorage.getItem(playlistHandoff) || 'null');
    window.sessionStorage.removeItem(playlistHandoff);
    if (!flags.autoNext || !arrival || arrival.target !== location.pathname + location.search ||
        !Number.isFinite(arrival.expiresAt) || arrival.expiresAt < Date.now()) arrival = null;
  } catch { arrival = null; }
  el('autoNext').checked = flags.autoNext;
  el('stopPlaylist').hidden = !flags.autoNext;
  if (flags.autoNext) nextStatus('waiting', '连播已开启；等待视频播完');
  function stopPlaylist(reason) {
    playlistGeneration += 1;
    nextEndedAt = nextDueAt = null;
    nextDestination = nextSource = arrival = null;
    nextBusy = false;
    lookupFailures = 0;
    lookupRetryAt = 0;
    flags.autoNext = false;
    el('autoNext').checked = false;
    el('stopPlaylist').hidden = true;
    try {
      window.sessionStorage.setItem(playlistSetting, 'false');
      window.sessionStorage.removeItem(playlistHandoff);
    } catch {}
    nextStatus('stopped', reason);
  }
  function changePlaylistSetting() {
    if (!el('autoNext').checked) { stopPlaylist('连播已关闭'); return; }
    try { window.sessionStorage.setItem(playlistSetting, 'true'); }
    catch { el('autoNext').checked = false; nextStatus('stopped', '无法保存连播设置，请检查浏览器存储权限'); return; }
    flags.autoNext = true;
    lookupFailures = 0;
    lookupRetryAt = 0;
    el('stopPlaylist').hidden = false;
    nextStatus('waiting', '连播已开启；等待视频播完');
    if (video && video.ended) queueNextVideo(video);
  }
  el('autoNext').addEventListener('change', changePlaylistSetting);
  el('retryPlaylist').addEventListener('click', () => {
    el('autoNext').checked = true;
    changePlaylistSetting();
  });
  el('stopPlaylist').addEventListener('click', () => stopPlaylist('已停止连播'));
  function queueNextVideo(media) {
    if (!flags.autoNext || media !== video || nextEndedAt !== null || nextBusy) return;
    nextSource = media;
    nextEndedAt = Date.now();
    nextStatus('saving', '视频已播完，等待网站保存记录');
  }
  function activityUrl(href) {
    try {
      const url = new URL(href, location.href);
      if (url.origin !== location.origin || !/^\/mod\/[a-z][a-z0-9_]*\/view\.php$/.test(url.pathname) ||
          !/^\d+$/.test(url.searchParams.get('id') || '')) return null;
      return new URL(`${url.pathname}?id=${url.searchParams.get('id')}`, location.origin);
    } catch { return null; }
  }
  async function sidebarMetadata() {
    // 读取左侧目录已使用的Moodle状态，区别可见的无独立页面条目与不可访问的活动。
    if (typeof window.require !== 'function') return null;
    return new Promise(resolve => {
      let settled = false;
      const finish = value => { if (settled) return; settled = true; clearTimeout(timeout); resolve(value); };
      const timeout = setTimeout(() => finish(null), 2000);
      try {
        window.require(['core_courseformat/courseeditor'], module => {
          try {
            const editor = module.getCurrentCourseEditor();
            finish(editor && typeof editor.get === 'function' ? id => editor.get('cm', id) : null);
          } catch { finish(null); }
        }, () => finish(null));
      } catch { finish(null); }
    });
  }
  function activityCandidate(url, node, info = null) {
    return { url, title: String(info?.name || node?.textContent || node?.getAttribute('title') || '').trim() };
  }
  function nextActivity(doc, coursePage = false, metadata = null) {
    const current = activityUrl(location.href)?.href;
    const rows = [...doc.querySelectorAll(coursePage ? '.course-content li.activity' : '.courseindex-item[data-for="cm"]')];
    const currentId = new URL(location.href).searchParams.get('id');
    const rowIndex = rows.findIndex(row => row.getAttribute('data-id') === currentId ||
      [...row.querySelectorAll('a[href*="/mod/"]')].some(link => activityUrl(link.getAttribute('href'))?.href === current));
    if (rowIndex >= 0) {
      for (const row of rows.slice(rowIndex + 1)) {
        const id = row.getAttribute('data-id') || (row.getAttribute('id') || '').match(/(?:module|activity)-(\d+)$/)?.[1];
        let info = null;
        try { info = metadata && id ? metadata(String(id)) : null; } catch {}
        if (info && [false, 0, '0'].includes(info.uservisible)) throw new Error('下一活动访问受限，已停止；未跳过此项');
        const restricted = row.matches?.('.dimmed,[aria-disabled="true"]');
        const inlineState = info && [true, 1, '1'].includes(info.uservisible) &&
          Object.prototype.hasOwnProperty.call(info, 'url') && !info.url;
        const inlineMarkup = row.matches?.('.modtype_label,[data-modname="label"]');
        if (!restricted && (inlineState || inlineMarkup)) {
          diagnostic.autoNextInlineItemsSkipped += 1;
          continue;
        }
        const link = row.querySelector('a[href*="/mod/"]');
        const url = link && activityUrl(link.getAttribute('href'));
        if (restricted) throw new Error('下一活动访问受限，已停止；未跳过此项');
        if (!url) throw Object.assign(new Error('下一条目没有独立活动链接，正在核对课程目录'), { needsDirectory: !coursePage });
        diagnostic.autoNextDirectorySource = coursePage ? 'course-page' : 'sidebar';
        return activityCandidate(url, link, info);
      }
      return null;
    }
    const direct = doc.querySelector('#next-activity-link');
    if (direct && !direct.hasAttribute('disabled') && direct.getAttribute('aria-disabled') !== 'true') {
      const url = activityUrl(direct.getAttribute('href'));
      if (url && url.href !== current) return activityCandidate(url, direct);
    }
    const selector = coursePage ? '.course-content a[href*="/mod/"]' :
      '#courseindex a[href*="/mod/"],#course-index a[href*="/mod/"],[data-region="courseindex"] a[href*="/mod/"]';
    const ordered = [];
    for (const node of doc.querySelectorAll(selector)) {
      const url = activityUrl(node.getAttribute('href'));
      if (url && !ordered.some(item => item.url.href === url.href)) ordered.push(activityCandidate(url, node));
    }
    const index = ordered.findIndex(item => item.url.href === current);
    return index >= 0 ? ordered[index + 1] || null : null;
  }
  async function readCoursePage(url) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url.href, { credentials: 'same-origin', signal: controller.signal });
      if (!response.ok && (response.status === 408 || response.status >= 500)) {
        throw Object.assign(new Error('目录页面暂时不可用'), { retryable: true });
      }
      if (!response.ok || new URL(response.url).origin !== location.origin ||
          /\/login\//.test(new URL(response.url).pathname)) throw new Error('页面不可访问或需要登录');
      return new DOMParser().parseFromString(await response.text(), 'text/html');
    } finally { clearTimeout(timeout); }
  }
  async function findNextVideo() {
    const generation = playlistGeneration;
    try {
      diagnostic.autoNextInlineItemsSkipped = 0;
      const metadata = await sidebarMetadata();
      if (generation !== playlistGeneration) return;
      let next = null;
      try { next = nextActivity(document, false, metadata); }
      catch (error) { if (!error?.needsDirectory) throw error; }
      if (!next) {
        const links = [...document.querySelectorAll('a[href*="/course/view.php"]')]
          .map(node => { try { return new URL(node.getAttribute('href'), location.href); } catch { return null; } })
          .filter(url => url && url.origin === location.origin && url.pathname === '/course/view.php' && /^\d+$/.test(url.searchParams.get('id') || ''));
        const courseId = (document.body.className || '').match(/(?:^|\s)course-(\d+)(?:\s|$)/)?.[1];
        const unique = [...new Set(links.map(url => url.searchParams.get('id')))];
        const id = courseId || (unique.length === 1 ? unique[0] : null);
        if (!id) throw new Error('无法确定课程目录，请手动选择下一视频');
        next = nextActivity(await readCoursePage(new URL(`/course/view.php?id=${id}`, location.origin)), true, metadata);
      }
      if (generation !== playlistGeneration) return;
      if (!next) throw new Error('没有找到下一活动，已停止连播');
      // 不同校本部署的视频可能挂在 fsresource / video / vod / panopto 等模块下，
      // 也可能只是 resource 里的一个媒体文件；只按“模块 + 标题/路径是否为媒体”判断，不写死单个模块名。
      const videoModule = /^\/mod\/(?:fsresource|video|vod|panopto|h5pactivity)\/view\.php$/.test(next.url.pathname);
      const mediaLike = /\.(?:mp4|m4v|webm|mov|ogv|ogg|avi|mkv|flv|m3u8)(?=$|[\s（(])/i.test(next.title) ||
        /\.(?:mp4|m4v|webm|mov|ogv|ogg|avi|mkv|flv|m3u8)$/i.test(next.url.pathname);
      if (!videoModule && !mediaLike) {
        throw new Error('下一项不像是视频资源，请手动完成或选择');
      }
      nextDestination = next.url;
      lookupFailures = 0;
      lookupRetryAt = 0;
      nextDueAt = Date.now() + 3000;
      nextStatus('countdown', `已找到下一视频${diagnostic.autoNextInlineItemsSkipped ? `（略过${diagnostic.autoNextInlineItemsSkipped}个目录标题/标签）` : ''}，3秒后跳转；可点击停止连播`);
    } catch (error) {
      if (generation === playlistGeneration) {
        const transient = error && (error.retryable || ['TypeError', 'AbortError'].includes(error.name));
        if (transient && lookupFailures < 3) {
          const seconds = 5 * 2 ** lookupFailures++;
          diagnostic.autoNextLookupRetries += 1;
          lookupRetryAt = Date.now() + seconds * 1000;
          nextStatus('retrying', `目录加载暂时失败，${seconds}秒后自动重试（${lookupFailures}/3）`);
        } else stopPlaylist(error instanceof Error ? error.message : '无法识别下一视频，请手动选择');
      }
    } finally { if (generation === playlistGeneration) nextBusy = false; }
  }
  function updatePlaylist() {
    if (!flags.autoNext || !video) return;
    if (nextEndedAt !== null && (video !== nextSource || !video.ended)) {
      playlistGeneration += 1;
      nextEndedAt = nextDueAt = null;
      nextDestination = nextSource = null;
      nextBusy = false;
      lookupFailures = lookupRetryAt = 0;
      nextStatus('waiting', '当前视频继续播放，等待播完');
      return;
    }
    if (!arrival && video.ended && diagnostic.autoNextState !== 'navigating') queueNextVideo(video);
    if (arrival && !arrivalTried) {
      const reason = resumeBlockReason(video, true);
      if (reason) { nextStatus('blocked', `${reason}；恢复后自动继续连播`); return; }
      if (Date.now() > arrival.expiresAt) { stopPlaylist('播放器加载超时，请手动播放'); return; }
      if (video.readyState < 2 || video.seeking || Date.now() < arrivalRetryAt) return;
      arrivalTried = true;
      const media = video;
      if (arrival.muted === true) media.muted = true;
      nextStatus('starting', '尝试播放下一视频');
      const generation = playlistGeneration;
      const intentGeneration = resumeState(media).generation;
      const valid = () => generation === playlistGeneration && flags.autoNext && media === video &&
        intentGeneration === resumeState(media).generation;
      diagnostic.autoNextStartAttempts += 1;
      Promise.resolve().then(async () => {
        if (!valid() || resumeBlockReason(media, true)) return false;
        try { await media.play(); }
        catch (error) {
          if (!valid()) return false;
          if (error?.name !== 'NotAllowedError' || media.muted || resumeBlockReason(media, true)) throw error;
          media.muted = true;
          try { await media.play(); }
          catch (mutedError) { media.muted = false; throw mutedError; }
          diagnostic.autoNextMutedFallback = true;
        }
        return true;
      }).then(started => {
        if (!valid()) {
          if (generation === playlistGeneration && media === video) arrival = null;
          return;
        }
        if (!started) { arrivalTried = false; return; }
        arrival = null;
        nextStatus('waiting', media.muted ? '下一视频已自动静音播放；可用播放器取消静音' : '下一视频已开始；等待播完');
      }).catch(error => {
        if (!valid()) {
          if (generation === playlistGeneration && media === video) arrival = null;
          return;
        }
        if (error?.name === 'AbortError' && diagnostic.autoNextStartAttempts < 3) {
          arrivalTried = false;
          arrivalRetryAt = Date.now() + 2000;
          nextStatus('retrying', '播放器加载中断，2秒后自动重试');
        } else {
          arrival = null;
          nextStatus('blocked', '浏览器或播放器未允许启动（含静音尝试），需要点击网页播放按钮');
        }
      });
    }
    if (nextEndedAt === null || nextBusy) return;
    const reason = resumeBlockReason(video, true);
    if (reason) { nextStatus('blocked', `${reason}；恢复后自动继续连播`); return; }
    if (Date.now() - nextEndedAt < 2000 || activeRequests.size) {
      if (Date.now() - nextEndedAt > 20000) stopPlaylist('等待网站保存播放记录超时，请手动检查');
      return;
    }
    if (nextDestination) {
      if (Date.now() < nextDueAt) return;
      try {
        window.sessionStorage.setItem(playlistHandoff, JSON.stringify({
          target: nextDestination.pathname + nextDestination.search, expiresAt: Date.now() + 120000, muted: video.muted === true,
        }));
        nextStatus('navigating', '正在打开下一视频');
        nextEndedAt = null;
        location.assign(nextDestination.href);
      } catch { stopPlaylist('无法打开下一视频，请手动选择'); }
      return;
    }
    if (Date.now() < lookupRetryAt) return;
    nextBusy = true;
    nextStatus('finding', '正在按课程目录寻找下一视频');
    findNextVideo();
  }

  function allow(instance) {
    if (!instance.antiBot) return;
    if (!snapshots.has(instance)) {
      const {requiresChallenge,challengeIntervalMs,challengePassUntil,nextChallengeAt} = instance.antiBot;
      snapshots.set(instance,{requiresChallenge,challengeIntervalMs,challengePassUntil,nextChallengeAt});
    }
    Object.assign(instance.antiBot,{requiresChallenge:false,challengeIntervalMs:0,challengePassUntil:Number.MAX_SAFE_INTEGER,nextChallengeAt:Number.MAX_SAFE_INTEGER});
  }
  function installPatches() {
    if (installed) return;
    if (typeof TCPlayerWrapper === 'undefined') {
      // 常见于脚本被放进隔离世界（isolated world）、或站点把播放器类改名/改包。
      throw new Error('拿不到页面里的播放器类：脚本没有运行在页面上下文，或本站播放器不是 TCPlayerWrapper。请确认使用的是 Tampermonkey 且“注入模式/沙箱”为页面上下文（原始世界），刷新后重试。');
    }
    const proto = TCPlayerWrapper.prototype;
    const check = proto.isChallengePassed, policy = proto.updateChallengePolicyByDuration, popup = proto.openHumanChallenge;
    const upload = proto.ajaxOrder;
    if (proto[Symbol.for('local.scnu.continuous-playback.v1')] || (check && check[Symbol.for('local.scnu.content-time.v1')])) {
      throw new Error('检测到已加载的同类补丁。请只保留一份脚本后刷新。');
    }
    if ([check,policy,popup,proto.setTimerInterval,upload].some(fn => typeof fn !== 'function')) {
      throw new Error('播放器接口与脚本预期不同（缺少计时/确认/上报方法），未应用补丁；进度条、倍速与连播不受影响。');
    }
    const source = Function.prototype.toString.call(proto.setTimerInterval);
    // 不写死 250ms：从站点代码里读出实际步长，改版后仍能按比例折算。
    const detectedTick = Number((source.match(/viewTotalTime\s*\+=\s*(\d+)/) || [])[1]);
    if (!Number.isFinite(detectedTick) || detectedTick <= 0 || !/isChallengePassed\s*\(/.test(source)) {
      throw new Error('站点计时逻辑与脚本预期不同（未找到 viewTotalTime 累加），未应用补丁；进度条、倍速与连播不受影响。');
    }
    timerTickMs = detectedTick;
    // 用户主动勾选，或在视频正常播放后恢复同一标签页已保存的选择时才安装。
    proto.isChallengePassed = function (...args) {
      observedInstance = this;
      if (flags.confirmation) allow(this);
      const passed = Reflect.apply(check,this,args);
      if (passed && flags.timing && this.playerState === 1 && Number.isFinite(this.viewTotalTime)) {
        try {
          const rate = Number(this.player.playbackRate());
          diagnostic.sdkPlaybackRate = Number.isFinite(rate) ? rate : null;
          if (Number.isFinite(rate) && rate > 0) this.viewTotalTime += timerTickMs*(rate-1);
        } catch { /* 无法读取倍速时使用原计时。 */ }
      }
      diagnostic.tickCount += 1;
      diagnostic.lastTickAt = Date.now();
      diagnostic.gatePassed = Boolean(passed);
      diagnostic.pendingMs = Number.isFinite(this.viewTotalTime) ? this.viewTotalTime + (passed ? timerTickMs : 0) : null;
      diagnostic.uploadTimerPresent = Boolean(this.task);
      diagnostic.configuredUploadIntervalMs = finite(this.taskUpdateTime);
      return passed;
    };
    proto.ajaxOrder = function (...args) {
      observedInstance = this;
      diagnostic.uploadCallCount += 1;
      diagnostic.lastUploadCallAt = Date.now();
      diagnostic.lastUploadPendingMs = finite(this.viewTotalTime);
      diagnostic.configuredUploadIntervalMs = finite(this.taskUpdateTime);
      return Reflect.apply(upload, this, args);
    };
    proto.updateChallengePolicyByDuration = function (...args) {
      return flags.confirmation ? allow(this) : Reflect.apply(policy,this,args);
    };
    proto.openHumanChallenge = function (...args) {
      return flags.confirmation ? allow(this) : Reflect.apply(popup,this,args);
    };
    installed = true;
    watchStartedAt = Date.now();
  }
  function recoverPeriodicUpload() {
    // 仅在计时有累计、播放器正常播放，且原上报方法超过两个周期未被调用时恢复一次。
    // 有在途请求或服务器已明确拒绝时，不发送补救请求。
    const instance = observedInstance;
    if (!installed || (!flags.timing && !flags.confirmation) || !instance || !video || video.paused ||
        video.error || video.readyState < 2 || video.isConnected === false || activeRequests.size ||
        diagnostic.accepted === false || diagnostic.periodicRecoveryCount ||
        typeof instance.clearTaskInterval !== 'function' || typeof instance.setTaskInterval !== 'function' ||
        !Number.isFinite(instance.viewTotalTime) || instance.viewTotalTime <= 0) return;
    const interval = finite(instance.taskUpdateTime);
    if (interval === null || interval < 1000 || interval > 60000) return;
    const lastActivity = Math.max(watchStartedAt, diagnostic.lastUploadCallAt || 0, diagnostic.lastSentAt || 0);
    if (Date.now() - lastActivity < Math.max(30000, interval * 2 + 2000)) return;
    diagnostic.periodicRecoveryCount += 1;
    diagnostic.periodicRecoveryAt = Date.now();
    try {
      instance.clearTaskInterval();
      instance.setTaskInterval();
      message('原上报方法长时间未被调用，已按网站原周期恢复一次。下方记录仍以服务器返回值为准。');
    } catch {
      diagnostic.periodicRecoveryError = '恢复原上报定时器失败';
      message('恢复原上报定时器失败，请生成脱敏诊断。');
    }
  }
  for (const name of ['timing','confirmation']) {
    el(name).addEventListener('change', () => {
      try {
        let confirmationSaved = true;
        if (el(name).checked && (!video || !played.has(video))) throw new Error('请先让原播放器正常播放。');
        if (el(name).checked) installPatches();
        flags[name] = el(name).checked;
        if (name === 'confirmation') {
          confirmationRestorePending = false;
          try { window.sessionStorage.setItem(confirmationSetting, String(flags.confirmation)); }
          catch { confirmationSaved = false; }
        }
        if (name === 'confirmation' && !flags.confirmation) {
          for (const [instance,snapshot] of snapshots) if (instance.antiBot) Object.assign(instance.antiBot,snapshot);
          snapshots.clear();
        }
        message(`${name === 'timing' ? '倍速计时' : '跳过确认'}${flags[name] ? '已启用' : '已关闭'}。${confirmationSaved ? '' : '浏览器未允许保存；切换页面后可能需要重新设置。'}`);
      } catch (error) {
        el(name).checked = flags[name];
        message(error instanceof Error ? error.message : String(error));
        console.error('[砺儒云 1.3]',error);
      }
    });
  }
  el('seek').addEventListener('input', () => { dragging = true; });
  el('seek').addEventListener('change', () => {
    try { if (video && !el('seek').disabled) video.currentTime = Number(el('seek').value); }
    catch { message('播放器拒绝了跳转。'); }
    dragging = false;
  });
  el('seek').addEventListener('blur', () => { dragging = false; });
  el('rate').addEventListener('change', () => {
    try { if (video && !el('rate').disabled) video.playbackRate = Number(el('rate').value); }
    catch { message('播放器拒绝了倍速设置。'); }
  });
  function update() {
    observeUploads();
    pruneActiveRequests();
    readPageRecords();
    recoverPeriodicUpload();
    const gate = diagnostic.gatePassed === null ? '未观察到（扩展未启用时不采集）' : diagnostic.gatePassed ? '允许累计' : '验证未放行';
    const pending = diagnostic.pendingMs === null ? '--' : (diagnostic.pendingMs / 1000).toFixed(2);
    const reply = diagnostic.httpStatus === null ? '--' : `HTTP ${diagnostic.httpStatus}，${diagnostic.accepted === true ? '接口返回成功（不代表时长入账）' : diagnostic.accepted === false ? '接口返回失败' : '结果未识别'}`;
    const credit = diagnostic.creditStatus === 'pending' ? '等待服务器响应，尚不能判断入账情况' :
      diagnostic.creditStatus === 'unchanged' ? `服务器累计未增加，已连续 ${diagnostic.unchangedResponseCount} 次` :
      diagnostic.creditedSeconds === null ? '尚无可比较的服务器差值' : `两次成功响应之间，服务器累计变化 ${diagnostic.creditedSeconds} 秒`;
    el('diagnostic').textContent = `计时回调 ${diagnostic.tickCount} 次，${gate}；待上报约 ${pending} 秒。已观察到 ${diagnostic.sendCount} 次上报，最近发送 ${diagnostic.sentSeconds ?? '--'} 秒；响应 ${reply}；${credit}。服务器返回 ${diagnostic.serverSeconds ?? '--'} 秒、${diagnostic.serverProgress ?? '--'}%；页面显示 ${diagnostic.pageSeconds ?? '--'} 秒、${diagnostic.pageProgress ?? '--'}%。显示修复 ${diagnostic.displayRepairCount} 次。`;
    // 这里只读媒体状态；不修改播放器组件、媒体地址或加载流程。
    video = findVideo();
    recoverUnexpectedPause();
    updatePlaylist();
    const ready = Boolean(video && video.readyState >= 2 && Number.isFinite(video.duration) && video.duration > 0);
    for (const name of ['seek','rate']) el(name).disabled = !ready;
    for (const name of ['timing','confirmation']) el(name).disabled = !ready || !played.has(video);
    el('env').textContent = `页面上下文：${typeof TCPlayerWrapper === 'undefined' ? '拿不到播放器类（可能被隔离世界/站点改版）' : '正常'} · 视频元素：${video ? (video.id || '<video>') : '未找到'} · 计时步长：${timerTickMs}ms`;
    applyView(Boolean(video));
    if (!video) {
      el('status').textContent = '未发现视频元素：请确认这门课用的是页面内播放器；若视频在其它课程模块或内嵌框架里，本面板不会生效。';
      return;
    }
    if (!watched.has(video)) {
      watched.add(video);
      video.addEventListener('playing', () => { played.add(video); update(); });
      const media = video;
      media.addEventListener('ended', () => {
        queueNextVideo(media);
      });
    }
    if (ready && !video.paused && video.currentTime > 0 && !video.error) played.add(video);
    if (confirmationRestorePending && ready && played.has(video)) {
      confirmationRestorePending = false;
      try {
        installPatches();
        flags.confirmation = true;
        el('confirmation').checked = true;
        message('已恢复此标签页保存的“跳过前端按住确认”设置。');
      } catch (error) {
        el('confirmation').checked = false;
        message(`未能恢复跳过确认设置：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const name of ['timing','confirmation']) el(name).disabled = !ready || !played.has(video);
    if (video.error) el('status').textContent = `媒体错误码：${video.error.code}`;
    else if (!ready) el('status').textContent = `等待加载：readyState=${video.readyState}，networkState=${video.networkState}`;
    else {
      el('status').textContent = `${video.paused ? '已暂停' : '播放中'} · ${video.playbackRate}× · ${played.has(video) ? '可手动启用扩展' : '请先点击网页播放按钮'}`;
      el('seek').max = String(video.duration);
      if (!dragging) el('seek').value = String(video.currentTime);
      el('rate').value = String(video.playbackRate);
      el('position').textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`;
    }
  }
  update();
  setInterval(update,500);
})();
