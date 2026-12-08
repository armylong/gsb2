import './style.css';
import { ProofHost } from './proof/host';
import { Timeline } from './proof/types';
import type {
  ProofState,
  ProofVersion,
  SavedDraft,
  SealId,
  StampRequest,
  TimelineEvent,
} from './proof/types';

/* ---------------- 全局调试钩子（供 scripts/compare.ts 驱动与断言） ---------------- */

interface DebugSnapshot {
  version: ProofVersion;
  state: ProofState;
  instanceCount: number;
  activeSeal: SealId;
  fontPx: number;
  panelCollapsed: boolean;
  stamps: Array<{ reqId: string; sealId: SealId; status: StampRequest['status']; xPct: number; yPct: number }>;
  timeline: Array<{ seq: number; t: number; level: string; message: string; reqId?: string }>;
  resourceEntries: Array<{ name: string; url: string; duration: number }>;
  autoDone: boolean;
}

declare global {
  interface Window {
    sealDemo: {
      clickAt: (xPct: number, yPct: number) => Promise<void>;
      setSeal: (sealId: SealId) => void;
      togglePanel: () => void;
      saveDraft: () => SavedDraft;
      resetAll: () => void;
      snapshot: () => DebugSnapshot;
      autoDone: boolean;
    };
  }
}

/* ---------------- URL 参数：版本 / 延迟 / 自动化模式 ---------------- */

const params = new URLSearchParams(location.search);
const initialVersion: ProofVersion = params.get('version') === 'fixed' ? 'fixed' : 'buggy';
const engineDelayParam = Number(params.get('engineDelay'));
const assetsDelayParam = Number(params.get('assetsDelay'));
const autoMode = params.get('auto') === '1';
const lifecycleMode = params.get('scenario') === 'lifecycle';

const DRAFT_KEY = 'seal-proof-draft-v1';
const FONT_MIN = 14;
const FONT_MAX = 28;
const SEAL_LABEL: Record<SealId, string> = {
  contract: '合同专用章',
  finance: '财务专用章',
};

/* ---------------- DOM 引用 ---------------- */

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const docPaper = $<HTMLDivElement>('doc-paper');
const fontValue = $<HTMLSpanElement>('font-value');
const statusBadge = $<HTMLDivElement>('status-badge');
const stChunk = $<HTMLSpanElement>('st-chunk');
const stDownloaded = $<HTMLSpanElement>('st-downloaded');
const stReady = $<HTMLSpanElement>('st-ready');
const stInstances = $<HTMLSpanElement>('st-instances');
const timelineEl = $<HTMLOListElement>('timeline');
const draftSummary = $<HTMLDivElement>('draft-summary');
const draftJson = $<HTMLPreElement>('draft-json');
const proofPanel = $<HTMLElement>('proof-panel');
const panelToggle = $<HTMLButtonElement>('panel-toggle');
const delayEngine = $<HTMLInputElement>('delay-engine');
const delayAssets = $<HTMLInputElement>('delay-assets');
const delayEngineVal = $<HTMLSpanElement>('delay-engine-val');
const delayAssetsVal = $<HTMLSpanElement>('delay-assets-val');

/* ---------------- 应用状态 ---------------- */

const timeline = new Timeline();
let version: ProofVersion = initialVersion;
let activeSeal: SealId = 'contract';
let fontPx = 18;
let seq = 0;

interface MarkerRecord {
  request: StampRequest;
  marker: HTMLDivElement;
}
const markers = new Map<string, MarkerRecord>();

const host = new ProofHost(timeline, () => ({
  engineDelayMs: Number(delayEngine.value),
  assetsDelayMs: Number(delayAssets.value),
  onFulfill: handleFulfill,
  onDrop: handleDrop,
}));

/* ---------------- 时间线渲染 ---------------- */

function renderTimelineEvent(event: TimelineEvent): void {
  const li = document.createElement('li');
  li.className = `t-level-${event.level}`;
  const time = document.createElement('span');
  time.className = 't-time';
  time.textContent = `+${event.t.toFixed(0)}ms`;
  li.append(time, document.createTextNode(event.message));
  timelineEl.append(li);
  timelineEl.scrollTop = timelineEl.scrollHeight;
}
timeline.subscribe(renderTimelineEvent);

/* ---------------- 资源监控（由时间线事件驱动） ---------------- */

function setResourceState(id: string, state: 'idle' | 'loading' | 'done'): void {
  const row = document.querySelector<HTMLDivElement>(`.resource-row[data-resource="${id}"] .res-state`);
  if (!row) return;
  row.className = `res-state ${state}`;
  row.textContent = state === 'idle' ? '等待' : state === 'loading' ? '下载中…' : '已下载';
}

timeline.subscribe((event) => {
  if (event.message.includes('资源请求发出：seal-engine')) setResourceState('seal-engine', 'loading');
  if (event.message.includes('资源请求发出：seal-assets')) setResourceState('seal-assets', 'loading');
  if (event.message.includes('资源下载完成：seal-engine')) setResourceState('seal-engine', 'done');
  if (event.message.includes('资源下载完成：seal-assets')) setResourceState('seal-assets', 'done');

  const downloadMatch = event.message.match(/资源下载完成：(seal-engine|seal-assets)/);
  if (downloadMatch && stDownloaded.textContent === '—') {
    stDownloaded.textContent = `+${event.t.toFixed(0)}ms（${downloadMatch[1]}）`;
  }
  if (event.message.includes('插件已就绪')) {
    stReady.textContent = `+${event.t.toFixed(0)}ms`;
  }
});

/* ---------------- 状态轮询（徽标 / chunk / 实例数） ---------------- */

const STATE_LABEL: Record<ProofState, string> = {
  idle: '未加载',
  loading: '加载中',
  ready: '可以盖章',
  stalled: '卡死（下载完成但不可用）',
  disposed: '已卸载',
};

function pollState(): void {
  const state = host.state();
  statusBadge.className = `badge ${state}`;
  statusBadge.textContent = STATE_LABEL[state];
  stChunk.textContent = host.instanceCount > 0 ? `已下载（激活 ${host.instanceCount} 次）` : '未下载';
  stInstances.textContent = String(host.instanceCount);
  setVersionSwitchDisabled(host.isActivating);
}
setInterval(pollState, 250);
pollState();

function setVersionSwitchDisabled(disabled: boolean): void {
  document.querySelectorAll<HTMLButtonElement>('#version-switch button').forEach((btn) => {
    btn.disabled = disabled;
  });
}

/* ---------------- 盖章标记 ---------------- */

function addMarker(request: StampRequest): HTMLDivElement {
  const marker = document.createElement('div');
  marker.className = 'stamp-marker pending';
  marker.dataset.reqId = request.reqId;
  marker.textContent = String(markers.size + 1);
  marker.style.left = `${request.xPct}%`;
  marker.style.top = `${request.yPct}%`;
  docPaper.append(marker);
  return marker;
}

async function handleFulfill(info: { reqId: string; sealId: SealId }): Promise<void> {
  const record = markers.get(info.reqId);
  if (!record) return;
  record.marker.classList.remove('pending', 'dropped');
  record.marker.classList.add('fulfilled');

  // 印章绘制属于插件能力：只在真正落章时才把渲染模块拉进运行时
  const { renderSealSvg } = await import('./proof/seals');
  const seal = document.createElement('div');
  seal.className = 'stamp-rendered';
  seal.dataset.reqId = info.reqId;
  seal.style.left = `${record.request.xPct}%`;
  seal.style.top = `${record.request.yPct}%`;
  seal.innerHTML = renderSealSvg(info.sealId);
  docPaper.append(seal);
}

function handleDrop(reqId: string): void {
  const record = markers.get(reqId);
  if (!record) return;
  record.marker.classList.remove('pending');
  record.marker.classList.add('dropped');
  record.marker.textContent = '丢';
  record.marker.title = '插件未就绪且无就绪队列，该操作已被丢弃';
}

/* ---------------- 文稿点击 = 选定盖章位置 ---------------- */

docPaper.addEventListener('click', async (ev) => {
  const rect = docPaper.getBoundingClientRect();
  const xPct = ((ev.clientX - rect.left) / rect.width) * 100;
  const yPct = ((ev.clientY - rect.top) / rect.height) * 100;
  await placeStamp(xPct, yPct);
});

async function placeStamp(xPct: number, yPct: number): Promise<void> {
  seq += 1;
  const reqId = `stamp-${seq}`;
  const request: StampRequest = {
    reqId,
    sealId: activeSeal,
    xPct: Number(xPct.toFixed(2)),
    yPct: Number(yPct.toFixed(2)),
    status: 'pending',
    createdAt: performance.now(),
  };
  const marker = addMarker(request);
  markers.set(reqId, { request, marker });
  timeline.emit('info', `选定盖章位置 ${reqId}（${request.xPct}%, ${request.yPct}%），印章=${SEAL_LABEL[activeSeal]}`);

  // 首次点击触发按需下载；进行中则单飞合并，请求随后直接交给插件（进入队列或被丢弃）
  await host.activate(version);
  host.stamp(request);
}

/* ---------------- 字号调整 ---------------- */

function setFontSize(next: number): void {
  fontPx = Math.min(FONT_MAX, Math.max(FONT_MIN, next));
  docPaper.style.fontSize = `${fontPx}px`;
  fontValue.textContent = `${fontPx}px`;
}
$<HTMLButtonElement>('font-dec').addEventListener('click', () => setFontSize(fontPx - 1));
$<HTMLButtonElement>('font-inc').addEventListener('click', () => setFontSize(fontPx + 1));

/* ---------------- 面板收起 / 展开（不重复启动插件） ---------------- */

panelToggle.addEventListener('click', () => {
  const collapsed = proofPanel.classList.toggle('collapsed');
  panelToggle.setAttribute('aria-expanded', String(!collapsed));
  panelToggle.textContent = collapsed ? '展开' : '收起';
  if (collapsed) {
    timeline.emit('info', '校样面板收起：插件实例保留运行，未销毁、未重启');
  } else {
    timeline.emit('info', '校样面板重新打开：不触发新的插件加载（单例仍在）');
    pollState();
  }
});

/* ---------------- 版本切换 ---------------- */

document.querySelectorAll<HTMLButtonElement>('#version-switch button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.version as ProofVersion;
    if (next === version || host.isActivating) return;
    host.teardown(version);
    version = next;
    document.querySelectorAll<HTMLButtonElement>('#version-switch button').forEach((b) => b.classList.toggle('active', b === btn));
    resetSessionVisuals();
    timeline.emit('info', `已切换到${next === 'buggy' ? '缺陷版（事件监听）' : '修复版（Promise + 就绪队列）'}，等待下次选位重新加载`);
  });
});

/* ---------------- 慢网预设与滑块 ---------------- */

const PRESETS: Record<string, { engine: number; assets: number }> = {
  normal: { engine: 200, assets: 300 },
  'engine-first': { engine: 300, assets: 2200 },
  'assets-first': { engine: 2200, assets: 300 },
};

function syncDelayLabels(): void {
  delayEngineVal.textContent = `${delayEngine.value}ms`;
  delayAssetsVal.textContent = `${delayAssets.value}ms`;
}

function applyPreset(name: string): void {
  const preset = PRESETS[name];
  if (!preset) return;
  delayEngine.value = String(preset.engine);
  delayAssets.value = String(preset.assets);
  syncDelayLabels();
  document.querySelectorAll<HTMLButtonElement>('#network-presets button').forEach((b) => b.classList.toggle('active', b.dataset.preset === name));
}

document.querySelectorAll<HTMLButtonElement>('#network-presets button').forEach((btn) => {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset ?? ''));
});
[delayEngine, delayAssets].forEach((input) => {
  input.addEventListener('input', () => {
    syncDelayLabels();
    document.querySelectorAll<HTMLButtonElement>('#network-presets button').forEach((b) => b.classList.remove('active'));
  });
});

/* ---------------- 印章切换（仅影响此后新章） ---------------- */

document.querySelectorAll<HTMLButtonElement>('#seal-switch button').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeSeal = btn.dataset.seal as SealId;
    document.querySelectorAll('#seal-switch button').forEach((b) => b.classList.toggle('active', b === btn));
    host.setSeal(activeSeal);
    timeline.emit('info', `当前印章切换为「${SEAL_LABEL[activeSeal]}」，已落下的章保持原类型`);
  });
});

/* ---------------- 样稿保存 / 恢复 / 重置 ---------------- */

function buildDraft(): SavedDraft {
  return {
    savedAt: new Date().toISOString(),
    fontSizePx: fontPx,
    activeSeal,
    stamps: [...markers.values()].map(({ request }) => ({
      reqId: request.reqId,
      sealId: request.sealId,
      xPct: request.xPct,
      yPct: request.yPct,
      status: request.status,
    })),
  };
}

function saveDraft(): SavedDraft {
  const draft = buildDraft();
  localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  const fulfilled = draft.stamps.filter((s) => s.status === 'fulfilled').length;
  const dropped = draft.stamps.filter((s) => s.status === 'dropped').length;
  const pending = draft.stamps.filter((s) => s.status === 'pending').length;
  draftSummary.textContent = `已保存 ${draft.stamps.length} 处：兑现 ${fulfilled} · 待处理 ${pending} · 丢弃 ${dropped}（字号 ${fontPx}px）`;
  draftJson.textContent = JSON.stringify(draft, null, 2);
  timeline.emit('ok', '样稿已写入 localStorage，保存内容与当前可见操作一致');
  return draft;
}

async function restoreDraft(): Promise<void> {
  const raw = localStorage.getItem(DRAFT_KEY);
  if (!raw) return;
  try {
    const draft = JSON.parse(raw) as SavedDraft;
    setFontSize(draft.fontSizePx);
    activeSeal = draft.activeSeal;
    document.querySelectorAll<HTMLButtonElement>('#seal-switch button').forEach((b) =>
      b.classList.toggle('active', b.dataset.seal === activeSeal),
    );
    await Promise.all(
      draft.stamps.map(async (s) => {
        seq += 1;
        const request: StampRequest = {
          reqId: s.reqId,
          sealId: s.sealId,
          xPct: s.xPct,
          yPct: s.yPct,
          status: s.status,
          createdAt: performance.now(),
        };
        const marker = addMarker(request);
        markers.set(request.reqId, { request, marker });
        if (s.status === 'fulfilled') {
          marker.classList.remove('pending');
          marker.classList.add('fulfilled');
          // 恢复已保存样稿同样按需加载渲染模块，文稿入口本身不包含印章绘制代码
          const { renderSealSvg } = await import('./proof/seals');
          const seal = document.createElement('div');
          seal.className = 'stamp-rendered';
          seal.style.left = `${s.xPct}%`;
          seal.style.top = `${s.yPct}%`;
          seal.innerHTML = renderSealSvg(s.sealId);
          docPaper.append(seal);
        } else if (s.status === 'dropped') {
          marker.classList.remove('pending');
          marker.classList.add('dropped');
          marker.textContent = '丢';
        }
      }),
    );
    draftSummary.textContent = `已恢复上次样稿：${draft.stamps.length} 处用印（纯本地恢复，未触发插件下载）`;
    draftJson.textContent = JSON.stringify(draft, null, 2);
    timeline.emit('ok', '从 localStorage 恢复样稿：仅恢复文稿与用印视图，校样插件保持未加载');
  } catch (err) {
    timeline.emit('error', `样稿恢复失败：${(err as Error).message}`);
  }
}

function resetSessionVisuals(): void {
  markers.forEach(({ marker }) => marker.remove());
  docPaper.querySelectorAll('.stamp-rendered').forEach((el) => el.remove());
  markers.clear();
  seq = 0;
  stDownloaded.textContent = '—';
  stReady.textContent = '—';
  setResourceState('seal-engine', 'idle');
  setResourceState('seal-assets', 'idle');
}

function resetAll(): void {
  host.teardown(version);
  resetSessionVisuals();
  localStorage.removeItem(DRAFT_KEY);
  draftSummary.textContent = '尚未保存';
  draftJson.textContent = '';
  timeline.emit('warn', '已重置：插件卸载、用印清空、本地样稿删除');
}

$<HTMLButtonElement>('btn-save').addEventListener('click', saveDraft);
$<HTMLButtonElement>('btn-reset').addEventListener('click', resetAll);

/* ---------------- 初始化 ---------------- */

if (Number.isFinite(engineDelayParam)) delayEngine.value = String(engineDelayParam);
if (Number.isFinite(assetsDelayParam)) delayAssets.value = String(assetsDelayParam);
syncDelayLabels();

document.querySelectorAll<HTMLButtonElement>('#version-switch button').forEach((b) =>
  b.classList.toggle('active', b.dataset.version === version),
);

void restoreDraft();
timeline.emit('info', `文稿入口已就绪（版本=${version === 'buggy' ? '缺陷版' : '修复版'}），校样插件尚未加载——入口保持轻量`);

/* ---------------- 自动化场景 ---------------- */

function snapshot(): DebugSnapshot {
  return {
    version,
    state: host.state(),
    instanceCount: host.instanceCount,
    activeSeal,
    fontPx,
    panelCollapsed: proofPanel.classList.contains('collapsed'),
    stamps: [...markers.values()].map(({ request }) => ({
      reqId: request.reqId,
      sealId: request.sealId,
      status: request.status,
      xPct: request.xPct,
      yPct: request.yPct,
    })),
    timeline: timeline.all().map((e) => ({ seq: e.seq, t: e.t, level: e.level, message: e.message, reqId: e.reqId })),
    resourceEntries: performance
      .getEntriesByType('resource')
      .filter((e) => e.name.includes('/resources/'))
      .map((e) => ({ name: e.name.split('?')[0], url: e.name, duration: Math.round(e.duration) })),
    autoDone: window.sealDemo.autoDone,
  };
}

window.sealDemo = {
  clickAt: (xPct, yPct) => placeStamp(xPct, yPct),
  setSeal: (sealId) => {
    activeSeal = sealId;
    document.querySelectorAll<HTMLButtonElement>('#seal-switch button').forEach((b) =>
      b.classList.toggle('active', b.dataset.seal === sealId),
    );
    host.setSeal(sealId);
  },
  togglePanel: () => panelToggle.click(),
  saveDraft,
  resetAll,
  snapshot,
  autoDone: false,
};

async function runAuto(): Promise<void> {
  // 初始化期间连选两处：验证未就绪操作是被排队（修复版）还是丢弃（缺陷版）
  await window.sealDemo.clickAt(30, 45);
  await window.sealDemo.clickAt(62, 70);

  if (lifecycleMode) {
    // 需求 4：先等插件到达终态，再执行收起/展开与保存，保证样稿反映已兑现状态
    const lifecycleDeadline = performance.now() + 9000;
    while (performance.now() < lifecycleDeadline) {
      const s = window.sealDemo.snapshot().state;
      if (s === 'ready' || s === 'stalled' || s === 'disposed') break;
      await new Promise((r) => setTimeout(r, 150));
    }
    // 修复版就绪队列在 ready 后同步兑现，再留一帧让 DOM 印章渲染完成
    await new Promise((r) => setTimeout(r, 100));
    window.sealDemo.setSeal('finance');
    await window.sealDemo.clickAt(48, 82);
    await new Promise((r) => setTimeout(r, 100));
    window.sealDemo.togglePanel();
    await new Promise((r) => setTimeout(r, 200));
    window.sealDemo.togglePanel();
    await new Promise((r) => setTimeout(r, 300));
    window.sealDemo.saveDraft();
  }

  // 等待插件到达终态（ready 或 stalled）
  const deadline = performance.now() + 9000;
  while (performance.now() < deadline) {
    const s = window.sealDemo.snapshot().state;
    if (s === 'ready' || s === 'stalled' || s === 'disposed') break;
    await new Promise((r) => setTimeout(r, 150));
  }
  // 卡死观察窗：缺陷版 stalled 标记最多需要约 1.4s
  await new Promise((r) => setTimeout(r, 1800));

  // 终态后再点一次：ready 的实例应当即兑现（与加载期间被丢的请求形成对照）；
  // stalled 的实例仍会丢弃，进一步证明卡死不可恢复。
  const finalState = window.sealDemo.snapshot().state;
  if (finalState === 'ready') {
    await window.sealDemo.clickAt(75, 30);
    await new Promise((r) => setTimeout(r, 300));
  }

  window.sealDemo.autoDone = true;
  console.log('[seal-demo] AUTO_DONE', JSON.stringify(snapshot()));
}

if (autoMode) {
  setTimeout(runAuto, 300);
}
