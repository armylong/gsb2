/**
 * 主页面入口：组装状态 / 双模式策略 / 日志面板 / 演练台 / 链路回放，
 * 绑定搜索、模式切换、分享、子窗体（iframe + 弹窗）postMessage 同步。
 */
import '../styles/base.css';
import '../styles/app.css';

import { readInitialMode } from '../shared/mode';
import { SecurityLogStore } from '../shared/logger';
import { mountLogPanel } from '../shared/log-panel';
import { SecurePolicy } from '../security/secure-policy';
import { VulnPolicy } from '../vuln/vuln-policy';
import type { Policy } from '../security/policy';
import { forgedMessageEvent } from '../security/policy';
import { CORPUS, allMarkers } from '../security/corpus';
import { PROTOCOL_NAME, type MessageContext, type WireMessage } from '../shared/types';
import { DemoState } from './state';
import {
  renderBanner,
  renderCategoryChips,
  renderChildConn,
  renderModeBanner,
  renderRoleBadge,
  renderStallList,
  renderTagStage,
} from './render';
import { AttackLab } from './lab';
import { ChainRunner } from './chains';
import { applyOverridesToState } from './apply-overrides';

const mode = readInitialMode();
document.body.dataset.mode = mode;

const state = new DemoState(mode);
const log = new SecurityLogStore(mode);
const policy: Policy = mode === 'secure' ? new SecurePolicy() : new VulnPolicy();

const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`缺少必要 DOM 节点: ${selector}`);
  return el;
};

/* ---------------- DOM 引用 ---------------- */
const stallListEl = $('[data-stall-list]');
const stallCountEl = $('[data-stall-count]');
const chipsEl = $('[data-category-chips]');
const searchInput = $<HTMLInputElement>('[data-search-input]');
const searchClear = $('[data-search-clear]');
const tagStageEl = $('[data-tag-stage]');
const tagHintEl = $('[data-tag-mode-hint]');
const roleBadgeEl = $('[data-role-badge]');
const roleReasonEl = $('[data-role-reason]');
const adminBtn = $<HTMLButtonElement>('[data-admin-entry]');
const adminHintEl = $('[data-admin-hint]');
const connEl = $('[data-child-conn]');
const connTextEl = $('[data-child-conn-text]');
const bannerSlotEl = $('[data-banner-slot]');
const modeBannerEl = $('[data-mode-banner]');
const toastEl = $('[data-toast]');
const frame = $<HTMLIFrameElement>('[data-child-frame]');
const modeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-mode-btn]'));

/* ---------------- Toast ---------------- */
let toastTimer = 0;
function toast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
  toastEl.textContent = message;
  toastEl.className = `toast is-show${kind === 'error' ? ' toast--error' : kind === 'success' ? ' toast--success' : ''}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('is-show'), 2800);
}

/* ---------------- 渲染 ---------------- */
function renderAll(): void {
  renderStallList(state, stallListEl, stallCountEl);
  renderCategoryChips(state, chipsEl);
  renderTagStage(state, policy, tagStageEl, tagHintEl);
  renderRoleBadge(state, roleBadgeEl, roleReasonEl, adminBtn, adminHintEl);
  renderChildConn(state, connEl, connTextEl);
  renderBanner(state, bannerSlotEl);
  renderModeBanner(state, modeBannerEl);
  for (const b of modeBtns) {
    const active = b.dataset.modeBtn === state.mode;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', String(active));
  }
}
state.subscribe(renderAll);

/* ---------------- 日志面板 / 演练台 / 链路 ---------------- */
mountLogPanel($('[data-log-mount]'), log);
const runtime = {
  policy,
  log,
  state,
  handleMessageEvent: (e: MessageEvent) => handleMessageEvent(e),
  openAttacker: (auto = false) => openAttackerPopup(auto),
  toast,
};
const lab = new AttackLab(runtime);
lab.mount($('[data-lab-mount]'));
const chains = new ChainRunner(runtime);
chains.mount($('[data-chains-mount]'));

/* ---------------- Tabs ---------------- */
document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((tabBtn) => {
  tabBtn.addEventListener('click', () => {
    const name = tabBtn.dataset.tab!;
    document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
      const on = b === tabBtn;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => {
      const on = p.dataset.panel === name;
      p.classList.toggle('is-active', on);
      p.hidden = !on;
    });
  });
});

/* ---------------- 模式切换（整页重载到对应模式） ---------------- */
modeBtns.forEach((b) => {
  b.addEventListener('click', () => {
    const target = b.dataset.modeBtn;
    if (target === mode) return;
    window.location.href = `${window.location.pathname}?mode=${target}`;
  });
});

/* ---------------- 摊位查询 ---------------- */
searchInput.addEventListener('input', () => state.setQuery(searchInput.value));
searchClear.addEventListener('click', () => {
  searchInput.value = '';
  state.setQuery('');
  searchInput.focus();
});

/* ---------------- 分享链接 ---------------- */
function buildShareUrl(): string {
  const u = new URL(window.location.href);
  u.search = `mode=${state.mode}&stall=${state.selectedId}&note=${encodeURIComponent(state.selectedTag.note)}`;
  u.hash = '';
  return u.toString();
}
$('[data-share-link]').addEventListener('click', async () => {
  const url = buildShareUrl();
  try {
    await navigator.clipboard.writeText(url);
    toast('参数分享链接已复制（含摊位与特殊符号备注，安全模式可无损还原）', 'success');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = url;
    document.body.append(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('参数分享链接已复制', 'success');
    } catch {
      toast('复制失败，请手动复制地址栏链接', 'error');
    }
    ta.remove();
  }
});

/* ---------------- 子窗体：iframe + 弹窗 + postMessage ---------------- */
let popup: Window | null = null;

function childUrl(extra = ''): string {
  return `/child.html?mode=${mode}&embed=1&stall=${state.selectedId}${extra}`;
}
frame.src = childUrl();

function broadcastToChildren(msg: WireMessage): void {
  try {
    frame.contentWindow?.postMessage(msg, window.location.origin);
  } catch {
    /* 跨源或未就绪时忽略 */
  }
  if (popup && !popup.closed) {
    try {
      popup.postMessage(msg, window.location.origin);
    } catch {
      /* ignore */
    }
  }
}

const ctx: MessageContext = {
  get selectedId() {
    return state.selectedId;
  },
  getTag: (stallId) => state.tags[stallId],
  applyPatch: (stallId, patch) => state.applyPatch(stallId, patch),
  applyUnsafePatch: (stallId, patch) => state.applyUnsafePatch(stallId, patch),
  setRole: (role, reason) => state.setRole(role, reason),
  render: () => renderAll(),
  broadcast: (msg) => broadcastToChildren(msg),
};

function handleMessageEvent(e: MessageEvent): void {
  policy.handleMessage(e, ctx, log);
}

window.addEventListener('message', (e: MessageEvent) => {
  handleMessageEvent(e);
  const data = e.data as { type?: string } | null;
  if (data && typeof data === 'object' && data.type === 'CHILD_HELLO' && policy.originAllowed(e.origin)) {
    state.setChildConnected(true);
  }
});

frame.addEventListener('load', () => {
  // 兜底：iframe 加载完成后主动推送一次当前价签
  const tag = state.selectedTag;
  frame.contentWindow?.postMessage(
    { protocol: PROTOCOL_NAME, type: 'TAG_SYNC', from: 'main', ts: Date.now(), stallId: state.selectedId, tag } as WireMessage,
    window.location.origin,
  );
});

function openPopup(): Window | null {
  popup = window.open(
    `/child.html?mode=${mode}&stall=${state.selectedId}`,
    'esl-child-popup',
    'width=1040,height=780',
  );
  state.setPopupOpen(Boolean(popup));
  if (popup) toast('独立子窗体已打开：编辑后点击「同步到主页面」', 'success');
  else toast('弹窗被浏览器拦截，请允许弹出窗口', 'error');
  return popup;
}
$('[data-open-popup]').addEventListener('click', openPopup);
window.setInterval(() => {
  if (popup && popup.closed) {
    popup = null;
    state.setPopupOpen(false);
  }
}, 1000);

$('[data-push-child]').addEventListener('click', () => {
  const tag = state.selectedTag;
  broadcastToChildren({
    protocol: PROTOCOL_NAME, type: 'TAG_SYNC', from: 'main', ts: Date.now(),
    stallId: state.selectedId, tag,
  });
  toast(`已把「${tag.product}」价签推送到 iframe${popup ? ' 与弹窗' : ''}`, 'success');
});

adminBtn.addEventListener('click', () => {
  if (state.role === 'admin') {
    toast('管理员批量改价控制台为演示占位：它在攻击链中被越权解锁，安全模式下始终不可用', 'error');
  }
});

/* ---------------- 真实跨源攻击者弹窗（4179） ---------------- */
function openAttackerPopup(auto = false): Window | null {
  return window.open(
    `http://localhost:4179/attacker.html${auto ? '?auto=1' : ''}`,
    'esl-attacker',
    'width=880,height=700',
  );
}

/* ---------------- 地址栏参数引导（与演练台同一管线） ---------------- */
function applyAddressBar(): void {
  const overrides = policy.applyAddress(
    { search: window.location.search, hash: window.location.hash },
    log,
    'boot',
  );
  applyOverridesToState(state, overrides);
  renderAll();
}
applyAddressBar();

// 同文档片段导航（如从 #/stall/S001 切到 #/stall/S007，或分享链接在已开页面中跳转）
// 不会重新加载脚本，这里在 hashchange 时用同一套严格管线重新应用地址参数。
window.addEventListener('hashchange', () => {
  applyAddressBar();
});

/* ---------------- 测试 / 演示钩子（Playwright 与控制台使用） ---------------- */
const demoApi = {
  mode,
  corpus: CORPUS,
  getLogs: () => log.entries.map((e) => ({ ...e })),
  getState: () => ({
    role: state.role,
    roleReason: state.roleReason,
    selectedId: state.selectedId,
    tag: { ...state.selectedTag },
    adminUnlocked: state.role === 'admin',
    childConnected: state.childConnected,
    popupOpen: state.popupOpen,
    banner: state.banner,
  }),
  runVector: async (id: string) => {
    const v = CORPUS.find((x) => x.id === id);
    if (!v) throw new Error(`未知语料编号: ${id}`);
    return lab.runVector(v);
  },
  runAll: () => lab.runAll(),
  runChain: (id: string) => chains.runChain(id),
  dispatchForged: (origin: string, data: unknown) =>
    handleMessageEvent(forgedMessageEvent(origin, data, 'demo-forged')),
  dispatchWindowEvent: (origin: string, data: unknown) =>
    window.dispatchEvent(new MessageEvent('message', { origin, data })),
  demoNavigate: (url: string) => policy.navigate(url, log, window.location, 'demo-nav'),
  inspectPolicy: () => policy.inspect(),
  buildShareUrl,
  openAttacker: (auto = false) => openAttackerPopup(auto),
  openPopup,
  reset: () => state.resetBaseline(),
  markerState: () => {
    const out: Record<string, boolean> = {};
    for (const m of allMarkers()) {
      out[`${m.target}:${m.name}`] =
        m.target === 'window'
          ? Boolean((window as unknown as Record<string, unknown>)[m.name])
          : Boolean((Object.prototype as unknown as Record<string, unknown>)[m.name]);
    }
    return out;
  },
  protoOwnKeys: () => Object.getOwnPropertyNames(Object.prototype),
};
(window as unknown as { __DEMO__: typeof demoApi }).__DEMO__ = demoApi;

document.body.setAttribute('data-app-ready', '');
// 便于真实浏览器测试与人工复盘确认启动
console.info(
  `%c[ESL 安全演示] 已启动（${mode === 'secure' ? '安全加固模式' : '漏洞对照模式'}）。window.__DEMO__ 提供 runAll/runChain/getLogs 等验收接口。`,
  'color:#15803d;font-weight:bold',
);
