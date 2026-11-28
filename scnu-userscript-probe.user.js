// ==UserScript==
// @name         砺儒云视频助手 · 安装自检探针
// @namespace    local.scnu.enable-seeking.probe
// @version      1.0.0
// @description  只用来判断"油猴到底有没有在页面上跑脚本"。出现在任意网页左下角的小胶囊就是证明；点开可复制一份自检信息。
// @homepageURL   https://github.com/xuemoliushi/scnu-enable-seeking
// @supportURL    https://github.com/xuemoliushi/scnu-enable-seeking/issues
// @downloadURL   https://raw.githubusercontent.com/xuemoliushi/scnu-enable-seeking/main/scnu-userscript-probe.user.js
// @updateURL     https://raw.githubusercontent.com/xuemoliushi/scnu-enable-seeking/main/scnu-userscript-probe.user.js
// @match        *://*/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';
  if (window.__scnuProbeLoaded) return;
  window.__scnuProbeLoaded = true;

  const host = document.createElement('div');
  host.id = 'scnu-probe-host';
  host.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    button{font:13px/1.4 system-ui,sans-serif;border:1px solid #ccd5df;border-radius:999px;background:#fff;color:#17212b;
      padding:8px 12px;box-shadow:0 4px 16px #0003;cursor:pointer;max-width:70vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    section{width:340px;max-width:calc(100vw - 24px);padding:12px;border:1px solid #ccd5df;border-radius:10px;background:#fff;
      color:#17212b;box-shadow:0 4px 24px #0003;font:13px/1.6 system-ui,sans-serif}
    textarea{width:100%;height:150px;box-sizing:border-box;font:12px/1.5 ui-monospace,monospace}
    small{color:#526272}hr{border:0;border-top:1px solid #e6ebf0;margin:8px 0}
    </style><button id="pill" type="button">🧪 探针运行中</button>
    <section id="panel" hidden>
      <strong>油猴自检</strong> <small id="ver"></small>
      <div id="facts"></div>
      <hr>
      <button id="copy" type="button">复制自检信息</button>
      <button id="hide" type="button">隐藏</button>
      <textarea id="out" readonly></textarea>
    </section>`;

  const el = id => root.getElementById(id);
  const mount = () => { if (document.body) document.body.appendChild(host); };
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount, { once: true });

  const facts = () => ({
    url: location.href,
    host: location.host,
    topFrame: window.top === window,
    userAgent: navigator.userAgent,
    scriptsRunning: true,
    playerClass: typeof window.TCPlayerWrapper === 'function' ? 'TCPlayerWrapper 存在' : '拿不到 TCPlayerWrapper',
    videoCount: document.querySelectorAll('video').length,
    videoIds: [...document.querySelectorAll('video')].map(v => v.id || '(no id)').slice(0, 5),
    mainPanel: document.getElementById('scnu-video-controls-v16') || document.getElementById('scnu-video-controls-v15')
      ? '主脚本已注入' : '主脚本未注入（本页可能不在脚本的生效范围内）',
    manager: (typeof GM_info !== 'undefined' && GM_info.scriptHandler) || '未知（未暴露 GM_info）',
    time: new Date().toISOString(),
  });

  const render = () => {
    const f = facts();
    el('ver').textContent = 'v1.0.0';
    el('pill').textContent = `🧪 探针运行中 · ${f.host}`;
    el('facts').innerHTML = [
      `<div>地址：${f.url}</div>`,
      `<div>播放器类：${f.playerClass}</div>`,
      `<div>video 元素：${f.videoCount} 个 ${f.videoIds.join(', ')}</div>`,
      `<div>主脚本：${f.mainPanel}</div>`,
      `<div>脚本管理器：${f.manager}</div>`,
    ].join('');
    el('out').value = JSON.stringify(f, null, 2);
  };

  el('pill').addEventListener('click', () => { render(); el('pill').hidden = true; el('panel').hidden = false; });
  el('hide').addEventListener('click', () => { el('panel').hidden = true; el('pill').hidden = false; });
  el('copy').addEventListener('click', async () => {
    const text = el('out').value;
    try { await navigator.clipboard.writeText(text); el('copy').textContent = '已复制'; }
    catch { el('out').select(); document.execCommand('copy'); el('copy').textContent = '已复制(兼容方式)'; }
    setTimeout(() => { el('copy').textContent = '复制自检信息'; }, 2000);
  });

  render();
  setTimeout(render, 1500);
})();