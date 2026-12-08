// 后台操作台入口：全场唯一包含讲稿编辑器的模块图。
// 职责：编辑讲稿（防抖自动提交 + 显式确认）、切段（上一段/下一段/跳段）、
// 连续调节速度、播放开关；所有变更经本地同步服务确认后广播给台前。

import { DEFAULT_SPEECH, cloneDefaultSpeech } from '../../shared/default-speech.js';
import { createSyncClient } from '../../shared/sync-client.js';
import { MSG, LIMITS, clampSpeed } from '../../shared/protocol.js';
import './backstage.css';

// 后台独有标记：验收脚本会在台前页面断言该标记不存在，证明编辑器代码从未被台前加载
window.__BACKSTAGE_ONLY_EDITOR__ = true;

const $ = (id) => document.getElementById(id);

const connPill = $('conn-pill');
const connText = $('conn-text');
const presencePill = $('presence-pill');
const revPill = $('rev-pill');
const dirtyHint = $('dirty-hint');
const titleInput = $('doc-title');
const listEl = $('paragraph-list');
const chipsEl = $('segment-chips');
const logEl = $('sync-log');

const currentIndexEl = $('current-index');
const currentIdEl = $('current-id');
const currentTextEl = $('current-text');
const nextLabelEl = $('next-label');
const nextTextEl = $('next-text');

const speedRange = $('speed-range');
const speedValue = $('speed-value');
const playPauseBtn = $('btn-playpause');

// 最近一次服务端确认的权威状态
let confirmed = {
  title: DEFAULT_SPEECH.title,
  paragraphs: cloneDefaultSpeech().paragraphs,
  currentId: DEFAULT_SPEECH.paragraphs[0].id,
  speed: LIMITS.defaultSpeed,
  playing: true,
  revision: 0,
  updatedAt: 0,
};

let dirty = false;
let autoCommitTimer = null;
const ackWaiters = []; // { kind, resolve, timer }

/* ---------------- 日志 ---------------- */

function log(message, kind = '') {
  const li = document.createElement('li');
  li.dataset.kind = kind;
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const t = document.createElement('time');
  t.textContent = time;
  li.append(t, document.createTextNode(` ${message}`));
  logEl.prepend(li);
  while (logEl.children.length > 50) logEl.lastElementChild.remove();
}

/* ---------------- 编辑器渲染 ---------------- */

function renderEditor(doc) {
  titleInput.value = doc.title || '';
  listEl.innerHTML = '';
  doc.paragraphs.forEach((p, i) => {
    listEl.appendChild(createParaCard(p, i));
  });
  rebuildChips();
  updateDirtyHint();
}

function createParaCard(p, index) {
  const card = document.createElement('div');
  card.className = 'para-card';
  card.dataset.id = p.id;
  card.dataset.current = p.id === confirmed.currentId ? 'true' : 'false';

  const head = document.createElement('div');
  head.className = 'para-head';

  const ordinal = document.createElement('span');
  ordinal.className = 'para-ordinal';
  ordinal.textContent = `第 ${String(index + 1).padStart(2, '0')} 段`;

  const idEl = document.createElement('span');
  idEl.className = 'para-id';
  idEl.textContent = p.id;

  const currentTag = document.createElement('span');
  currentTag.className = 'para-current-tag';
  currentTag.textContent = '当前段';
  currentTag.hidden = p.id !== confirmed.currentId;

  const spacer = document.createElement('span');
  spacer.className = 'para-spacer';

  const gotoBtn = document.createElement('button');
  gotoBtn.type = 'button';
  gotoBtn.className = 'btn btn-ghost para-goto';
  gotoBtn.dataset.action = 'goto';
  gotoBtn.textContent = '定位此段';
  gotoBtn.addEventListener('click', () => gotoSegment(p.id));

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn-ghost para-delete';
  delBtn.dataset.action = 'delete';
  delBtn.textContent = '删除';
  delBtn.addEventListener('click', () => {
    card.remove();
    markDirty();
    commitDoc({ reason: 'delete' });
  });

  head.append(ordinal, idEl, currentTag, spacer, gotoBtn, delBtn);

  const ta = document.createElement('textarea');
  ta.value = p.text;
  ta.dataset.id = p.id;
  ta.placeholder = '输入这一段的提词文本…';
  ta.addEventListener('input', onEditorInput);
  ta.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      commitDoc({ reason: 'shortcut' });
    }
  });

  card.append(head, ta);
  return card;
}

function rebuildChips() {
  chipsEl.innerHTML = '';
  confirmed.paragraphs.forEach((p, i) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.id = p.id;
    btn.dataset.active = p.id === confirmed.currentId ? 'true' : 'false';
    btn.textContent = `${i + 1}`;
    btn.title = p.text.slice(0, 40);
    btn.addEventListener('click', () => gotoSegment(p.id));
    li.appendChild(btn);
    chipsEl.appendChild(li);
  });
}

function readDoc() {
  const paragraphs = [...listEl.querySelectorAll('.para-card')].map((card) => ({
    id: card.dataset.id,
    text: card.querySelector('textarea').value,
  }));
  return { title: titleInput.value, paragraphs };
}

function updateDirtyHint() {
  dirtyHint.dataset.dirty = dirty ? 'true' : 'false';
  dirtyHint.textContent = dirty ? '有未确认修改（自动提交中…）' : '已与台前确认状态一致';
}

function markDirty() {
  dirty = true;
  updateDirtyHint();
  if (autoCommitTimer) clearTimeout(autoCommitTimer);
  autoCommitTimer = setTimeout(() => {
    autoCommitTimer = null;
    commitDoc({ reason: 'autosave' });
  }, 600);
}

function onEditorInput() {
  markDirty();
}

/* ---------------- 播放区 UI 同步 ---------------- */

function updatePlaybackUi(state) {
  confirmed = state;
  revPill.textContent = `rev ${state.revision}`;

  const idx = state.paragraphs.findIndex((p) => p.id === state.currentId);
  const total = state.paragraphs.length;
  currentIndexEl.textContent = `${String(Math.max(0, idx) + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
  currentIdEl.textContent = state.currentId || '—';
  const cur = state.paragraphs.find((p) => p.id === state.currentId);
  currentTextEl.textContent = cur ? cur.text : '—';

  const next = state.paragraphs[idx + 1];
  nextLabelEl.textContent = next ? `下一段预览（${next.id}）` : '已是最后一段';
  nextTextEl.textContent = next ? next.text : '没有下一段了。';

  playPauseBtn.textContent = state.playing ? '暂停滚动' : '继续滚动';

  // 正在拖动滑块时不要回写 value，避免打断拖拽；测试派发 input 时 value 已由调用方设置
  if (document.activeElement !== speedRange) {
    speedRange.value = String(state.speed);
    speedValue.textContent = String(state.speed);
  }

  // 卡片 / 导航的当前标记
  listEl.querySelectorAll('.para-card').forEach((card) => {
    const isCur = card.dataset.id === state.currentId;
    card.dataset.current = isCur ? 'true' : 'false';
    const tag = card.querySelector('.para-current-tag');
    if (tag) tag.hidden = !isCur;
  });
  chipsEl.querySelectorAll('button').forEach((btn) => {
    btn.dataset.active = btn.dataset.id === state.currentId ? 'true' : 'false';
  });
}

function setConnStatus(status) {
  connPill.dataset.conn = status === 'connected' ? 'connected' : status === 'disconnected' ? 'disconnected' : 'reconnecting';
  connText.textContent = {
    init: '连接中…',
    connecting: '连接同步服务…',
    connected: '已连接 · 状态已确认',
    reconnecting: '重连中…',
    disconnected: '连接断开（改动保留在本地）',
  }[status] || status;
}

/* ---------------- 提交与控制动作 ---------------- */

let syncClient = null;

function waitAck(kind, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const waiter = {
      kind,
      resolve,
      timer: setTimeout(() => {
        const i = ackWaiters.indexOf(waiter);
        if (i >= 0) ackWaiters.splice(i, 1);
        resolve({ timeout: true });
      }, timeoutMs),
    };
    ackWaiters.push(waiter);
  });
}

async function commitDoc(opts = {}) {
  if (autoCommitTimer) {
    clearTimeout(autoCommitTimer);
    autoCommitTimer = null;
  }
  const doc = readDoc();
  const sent = syncClient?.send({ type: MSG.DOC_COMMIT, doc, reason: opts.reason || 'manual', at: Date.now() });
  if (!sent) {
    log('同步连接未就绪，讲稿改动保留在编辑器', 'warn');
    return { ok: false, sent: false };
  }
  log(`推送讲稿（${doc.paragraphs.length} 段，${doc.title.length} 字标题）…`, '');
  const ack = await waitAck('doc');
  // 回执 / 回声到达后校准 dirty：DOM 与已确认内容一致则清除脏标记
  const serverDoc = confirmed;
  const sameAsServer =
    serverDoc.title === doc.title &&
    serverDoc.paragraphs.length === doc.paragraphs.length &&
    serverDoc.paragraphs.every((p, i) => p.id === doc.paragraphs[i].id && p.text === doc.paragraphs[i].text);
  if (sameAsServer) {
    dirty = false;
    updateDirtyHint();
  } else {
    // 提交后又有新键入：保持 dirty，防抖会再提交
    markDirty();
  }
  if (ack.timeout) log('讲稿确认回执超时', 'err');
  else log(`讲稿已被服务端确认（rev ${ack.revision}）并广播台前`, 'ok');
  return { ok: true, sent: true, ack };
}

function gotoSegment(id) {
  const exists = confirmed.paragraphs.some((p) => p.id === id);
  if (!exists) {
    log(`切段失败：未知段落 ${id}`, 'err');
    return false;
  }
  const sent = syncClient?.send({ type: MSG.SEGMENT_GOTO, id, at: Date.now() });
  // 乐观更新操作区，回声以服务端 revision 校准
  updatePlaybackUi({ ...confirmed, currentId: id });
  log(`切段 → ${id}${sent ? '' : '（连接未就绪）'}`, sent ? 'ok' : 'warn');
  return sent;
}

function stepSegment(delta) {
  const idx = confirmed.paragraphs.findIndex((p) => p.id === confirmed.currentId);
  const base = idx < 0 ? 0 : idx;
  const j = Math.min(confirmed.paragraphs.length - 1, Math.max(0, base + delta));
  return gotoSegment(confirmed.paragraphs[j].id);
}

function togglePlay() {
  const playing = !confirmed.playing;
  syncClient?.send({ type: MSG.PLAYBACK_COMMIT, patch: { playing }, at: Date.now() });
  updatePlaybackUi({ ...confirmed, playing });
  log(playing ? '台前恢复滚动' : '台前暂停滚动', '');
}

/* 速度连续调节：立即发首值，之后 70ms 节流发最新值；不重建任何 DOM */
let speedTimer = null;
let speedPending = null;
function handleSpeedInput() {
  const v = clampSpeed(speedRange.value);
  speedValue.textContent = String(v);
  speedPending = v;
  if (speedTimer) return;
  syncClient?.send({ type: MSG.SPEED_SET, speed: v, at: Date.now() });
  speedTimer = setTimeout(() => {
    speedTimer = null;
    if (speedPending != null) {
      syncClient?.send({ type: MSG.SPEED_SET, speed: speedPending, at: Date.now() });
      speedPending = null;
    }
  }, 70);
}

/* ---------------- 服务端消息 ---------------- */

function handleMessage(message) {
  switch (message.type) {
    case MSG.WELCOME:
    case MSG.STATE_UPDATE: {
      const prevRev = confirmed.revision;
      updatePlaybackUi(message.state);
      // 仅当本地没有未确认编辑时，才用权威讲稿重建编辑器（重连恢复 / 晚开）
      if (!dirty) renderEditor(message.state);
      if (message.type === MSG.WELCOME) {
        log(`已连接同步服务，恢复到最后确认状态 rev ${message.state.revision}（当前段 ${message.state.currentId}）`, 'ok');
      } else if (message.state.revision !== prevRev) {
        log(`收到状态广播 rev ${message.state.revision}：当前段 ${message.state.currentId}，速度 ${message.state.speed}`, '');
      }
      break;
    }
    case MSG.COMMIT_ACK: {
      const i = ackWaiters.findIndex((w) => w.kind === message.kind);
      if (i >= 0) {
        const w = ackWaiters.splice(i, 1)[0];
        clearTimeout(w.timer);
        w.resolve({ revision: message.revision });
      }
      break;
    }
    case MSG.PRESENCE: {
      presencePill.textContent = `台前窗口 ${message.clients?.stage ?? 0} · 后台 ${message.clients?.backstage ?? 0}`;
      break;
    }
    case MSG.PONG:
      break;
    default:
      break;
  }
}

/* ---------------- 绑定控件 ---------------- */

$('btn-commit').addEventListener('click', () => commitDoc({ reason: 'button' }));
$('btn-next').addEventListener('click', () => stepSegment(1));
$('btn-prev').addEventListener('click', () => stepSegment(-1));
playPauseBtn.addEventListener('click', togglePlay);
speedRange.addEventListener('input', handleSpeedInput);
document.querySelectorAll('.speed-presets .chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    speedRange.value = chip.dataset.speed;
    handleSpeedInput();
  });
});
$('btn-add-paragraph').addEventListener('click', () => {
  const id = `cue-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const doc = readDoc();
  doc.paragraphs.push({ id, text: '' });
  renderEditor(doc);
  // 聚焦新段
  const card = listEl.querySelector(`.para-card[data-id="${id}"] textarea`);
  card?.focus();
  markDirty();
});
$('btn-reset-default').addEventListener('click', () => {
  const doc = cloneDefaultSpeech();
  renderEditor(doc);
  dirty = true;
  commitDoc({ reason: 'reset-default' });
});
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && e.target !== titleInput) {
    // textarea 内的快捷键已在卡片上处理；这里兜底标题栏
    commitDoc({ reason: 'global-shortcut' });
  }
});

/* ---------------- 首屏（先用内置稿渲染，连接后以服务端状态校准） ---------------- */

renderEditor(DEFAULT_SPEECH);
updatePlaybackUi(confirmed);
log('后台操作台已加载内置虚构讲稿，正在连接本地同步服务…', '');

syncClient = createSyncClient({
  role: 'backstage',
  url: `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`,
  onStatus: setConnStatus,
  onMessage: handleMessage,
});

/* ---------------- 验收 / 自动化钩子（真实 Chrome 双窗口流程使用） ---------------- */

window.__BACKSTAGE__ = {
  ready: true,
  get confirmed() {
    return confirmed;
  },
  get dirty() {
    return dirty;
  },
  commitDoc,
  // 以真实 DOM 事件方式改写某段文本（textarea value + input 事件），随后等待服务端确认
  async setParagraphText(id, text) {
    const ta = listEl.querySelector(`.para-card[data-id="${CSS.escape(id)}"] textarea`);
    if (!ta) throw new Error(`paragraph ${id} not found`);
    ta.focus();
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return commitDoc({ reason: 'e2e-set-text' });
  },
  setTitle(text) {
    titleInput.value = text;
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    return commitDoc({ reason: 'e2e-title' });
  },
  setSpeed(v) {
    speedRange.value = String(clampSpeed(v));
    speedRange.dispatchEvent(new Event('input', { bubbles: true }));
    return speedValue.textContent;
  },
  goto(id) {
    return gotoSegment(id);
  },
  next() {
    return stepSegment(1);
  },
  prev() {
    return stepSegment(-1);
  },
  togglePlay() {
    togglePlay();
  },
  log,
};
