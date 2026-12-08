// 台前提词入口：只做三件事
//   1. 用构建内置的 DEFAULT_SPEECH 立即渲染（冷开即有字，不依赖服务）
//   2. 接入同步客户端，按 revision 单调应用后台最后确认的状态
//   3. 驱动 Prompter 滚字引擎与 HUD / 遥测
// 本文件及整个 src/stage/ 不引用任何后台编辑器模块。

import { DEFAULT_SPEECH, cloneDefaultSpeech } from '../../shared/default-speech.js';
import { createSyncClient, resolveWsUrl } from '../../shared/sync-client.js';
import { MSG, LIMITS } from '../../shared/protocol.js';
import { Prompter } from './prompter.js';
import { createStageTelemetry } from './telemetry.js';
import './stage.css';

const params = new URLSearchParams(window.location.search);
const localOnly = params.get('local') === '1';

const telemetry = createStageTelemetry();

const scroller = document.getElementById('scroller');
const track = document.getElementById('track');
const guide = document.querySelector('.focus-guide');
const titleEl = document.getElementById('hud-title');
const sourceEl = document.getElementById('hud-source');
const connDot = document.getElementById('hud-conn');
const connText = document.getElementById('hud-conn-text');
const banner = document.getElementById('offline-banner');
const segIndexEl = document.getElementById('hud-segment-index');
const segIdEl = document.getElementById('hud-segment-id');
const speedNumEl = document.getElementById('hud-speed-num');
const revEl = document.getElementById('hud-rev');

const prompter = new Prompter({ scroller, track, guide, telemetry });

// ---- 1) 冷开：本地默认稿同步首渲（在任何网络消息之前） ----
const initialDoc = cloneDefaultSpeech();
let currentState = {
  title: initialDoc.title,
  paragraphs: initialDoc.paragraphs,
  currentId: initialDoc.paragraphs[0].id,
  speed: LIMITS.defaultSpeed,
  playing: true,
  revision: 0,
  updatedAt: 0,
};

prompter.renderDoc(initialDoc);
titleEl.textContent = initialDoc.title;
prompter.setSpeed(LIMITS.defaultSpeed);
prompter.alignInstant(currentState.currentId);
telemetry.markInitialRender();
renderHud(currentState);

let lastRevision = -1;
let syncClient = null;

function renderHud(s) {
  const idx = s.paragraphs.findIndex((p) => p.id === s.currentId);
  const total = s.paragraphs.length;
  segIndexEl.textContent = `${String(Math.max(0, idx) + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
  segIdEl.textContent = s.currentId || '—';
  speedNumEl.textContent = String(s.speed);
  revEl.textContent = `rev ${s.revision}`;
}

function setConnStatus(status) {
  telemetry.recordConn(status);
  connDot.dataset.conn = status === 'connected' ? 'connected' : status === 'disconnected' ? 'disconnected' : 'reconnecting';
  const labels = {
    init: '初始化…',
    connecting: '连接后台…',
    connected: '已连接后台',
    reconnecting: '重连中…',
    disconnected: '连接断开 · 本地稿',
    local: '本地默认模式',
  };
  connText.textContent = labels[status] || status;
  banner.dataset.show = status === 'disconnected' ? 'true' : 'false';
}

// ---- 2) 权威状态应用：revision 守卫，旧消息一律丢弃，杜绝闪回旧稿 ----
function applyState(s, meta = {}) {
  if (!s || !Array.isArray(s.paragraphs) || s.paragraphs.length === 0) return;
  if (typeof s.revision === 'number' && s.revision <= lastRevision && meta.source === 'server') {
    return;
  }
  lastRevision = typeof s.revision === 'number' ? s.revision : lastRevision;
  currentState = s;

  telemetry.recordApplied(s, meta);

  // keyed  reconcile：改稿只改文本，滚动位置与速度循环不受影响
  prompter.renderDoc({ title: s.title, paragraphs: s.paragraphs });
  if (s.title) titleEl.textContent = s.title;

  prompter.setSpeed(s.speed ?? LIMITS.defaultSpeed);
  prompter.setPlaying(s.playing !== false);

  if (s.currentId && s.currentId !== prompter.activeId) {
    prompter.cueTo(s.currentId, {
      rev: s.revision,
      recvAt: meta.recvAt,
      reason: meta.reason || 'state',
    });
  } else if (s.currentId) {
    prompter.setActive(s.currentId);
  }

  renderHud(s);

  if (meta.source === 'server') {
    sourceEl.dataset.source = 'server';
    sourceEl.textContent = `后台已确认 · rev ${s.revision}`;
  }
}

function handleServerMessage(message, meta) {
  if (message.type === MSG.WELCOME || message.type === MSG.STATE_UPDATE) {
    applyState(message.state, {
      source: 'server',
      reason: message.type === MSG.WELCOME ? 'welcome' : 'update',
      recvAt: meta?.recvAt,
    });
  }
}

// ---- 3) 连接（?local=1 时完全不连，用于证明冷开本地内容可用） ----
if (localOnly) {
  setConnStatus('local');
  sourceEl.dataset.source = 'local';
  sourceEl.textContent = '内置默认稿（离线模式）';
} else {
  setConnStatus('connecting');
  syncClient = createSyncClient({
    role: 'stage',
    url: resolveWsUrl(),
    onStatus: setConnStatus,
    onMessage: handleServerMessage,
  });
}

// 资源审计快照（验收脚本也会直接读 PerformanceResourceTiming + CDP 字节数）
window.addEventListener('load', () => {
  setTimeout(() => {
    telemetry.resources = performance
      .getEntriesByType('resource')
      .map((e) => ({
        name: e.name,
        initiatorType: e.initiatorType,
        transferSize: e.transferSize,
        encodedBodySize: e.encodedBodySize,
        decodedBodySize: e.decodedBodySize,
        durationMs: Math.round(e.duration),
      }));
  }, 500);
});

// ---- 验收 / 调试钩子（只读为主，forceReconnect 供掉线恢复场景使用） ----
window.__stageTelemetry = telemetry;
window.__STAGE__ = {
  ready: true,
  localOnly,
  get state() {
    return currentState;
  },
  get connection() {
    return telemetry.connStatus;
  },
  forceReconnect() {
    syncClient?.forceReconnect();
  },
  // 测试辅助：直接读取当前段 DOM 文本
  currentText() {
    const el = track.querySelector(`.cue[data-active='true'] .cue-text`);
    return el ? el.textContent : null;
  },
  scrollTop() {
    return scroller.scrollTop;
  },
};
