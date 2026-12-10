/**
 * 价签编辑器子窗体（child.html）：
 *  - 被主页面以 iframe（?embed=1）或独立弹窗方式打开
 *  - 与主页面共用 freshmart-esl/v1 协议；同样运行双模式 Policy 做来源/消息校验
 *  - 表单编辑 → TAG_UPDATE 同步主页面；接收 TAG_SYNC 回填
 *  - 自身维护通信/拦截日志，并把新记录转发给主页面日志面板
 */
import '../styles/base.css';
import '../styles/child.css';

import { readInitialMode } from '../shared/mode';
import { SecurityLogStore } from '../shared/logger';
import { mountLogPanel } from '../shared/log-panel';
import { SecurePolicy } from '../security/secure-policy';
import { VulnPolicy } from '../vuln/vuln-policy';
import type { Policy } from '../security/policy';
import { PROTOCOL_NAME, type MessageContext, type TagView, type WireMessage } from '../shared/types';
import { STALLS, initialTag, stallById } from '../shared/data';

const mode = readInitialMode();
document.body.dataset.mode = mode;

const modeEl = document.querySelector<HTMLElement>('[data-child-mode]')!;
modeEl.textContent = mode === 'secure' ? '🛡️ 安全模式' : '⚠️ 漏洞对照模式';
modeEl.dataset.mode = mode;

const log = new SecurityLogStore(mode);
mountLogPanel(document.querySelector<HTMLElement>('[data-child-log-mount]')!, log, { compact: true });
const policy: Policy = mode === 'secure' ? new SecurePolicy() : new VulnPolicy();

/* ---------------- 表单元素 ---------------- */
const form = document.querySelector<HTMLFormElement>('[data-child-form]')!;
const fStall = document.querySelector<HTMLInputElement>('[data-f-stall]')!;
const fProduct = document.querySelector<HTMLInputElement>('[data-f-product]')!;
const fPrice = document.querySelector<HTMLInputElement>('[data-f-price]')!;
const fUnit = document.querySelector<HTMLInputElement>('[data-f-unit]')!;
const fOrigin = document.querySelector<HTMLInputElement>('[data-f-origin]')!;
const fSlogan = document.querySelector<HTMLInputElement>('[data-f-slogan]')!;
const fNote = document.querySelector<HTMLTextAreaElement>('[data-f-note]')!;
const connText = document.querySelector<HTMLElement>('[data-child-conn-text]')!;
const connDot = document.querySelector<HTMLElement>('[data-child-dot]')!;
const hintEl = document.querySelector<HTMLElement>('[data-child-hint]')!;

const urlParams = new URLSearchParams(window.location.search);
const stallId = urlParams.get('stall') ?? 'S001';
const seedStall = stallById(stallId) ?? STALLS[0];
let draft: TagView = initialTag(seedStall);

function fillForm(tag: TagView): void {
  fStall.value = tag.stallId;
  fProduct.value = tag.product;
  fPrice.value = String(tag.price);
  fUnit.value = tag.unit;
  fOrigin.value = tag.origin;
  fSlogan.value = tag.slogan;
  fNote.value = tag.note;
}
fillForm(draft);

function setConnected(on: boolean, text?: string): void {
  connDot.parentElement?.classList.toggle('is-on', on);
  connText.textContent = text ?? (on ? '已连接主窗体（来源校验通过）' : '正在连接主窗体…');
}
setConnected(false);

/* ---------------- 与主窗体通信 ---------------- */
function mainWindow(): Window | null {
  if (window.parent && window.parent !== window) return window.parent;
  if (window.opener && !window.opener.closed) return window.opener;
  return null;
}

function postToMain(msg: WireMessage): boolean {
  const target = mainWindow();
  if (!target) {
    // 独立打开（无 parent/opener）：静默返回 false，由调用方决定是否本地记录。
    // 注意：此处绝不能再写 log，否则「日志订阅→转发 SEC_LOG→无目标→写日志」会形成自激循环。
    return false;
  }
  // 子窗体与主应用同源（同一 Vite/preview 服务），targetOrigin 使用当前源
  target.postMessage(msg, window.location.origin);
  return true;
}

function sendHello(): boolean {
  return postToMain({
    protocol: PROTOCOL_NAME, type: 'CHILD_HELLO', from: 'child', ts: Date.now(),
    embed: urlParams.get('embed') === '1',
  });
}
// 模块执行即握手；主页面收到后会回推 TAG_SYNC
const helloOk = sendHello();
if (!helloOk) setConnected(false, '独立打开：未检测到主窗体（编辑器可本地使用）');
window.setTimeout(() => {
  if (mainWindow()) sendHello();
}, 300); // 兼容主页面监听稍晚注册的时序

/* ---------------- 入站消息（同样走双模式 Policy） ---------------- */
const ctx: MessageContext = {
  get selectedId() {
    return draft.stallId;
  },
  getTag: () => draft,
  applyPatch: (id, patch) => {
    if (draft.stallId !== id) return undefined;
    draft = { ...draft, ...patch, stallId: id, updatedAt: Date.now() };
    fillForm(draft);
    return draft;
  },
  applyUnsafePatch: (id, patch) => {
    if (draft.stallId !== id) return;
    Object.assign(draft, patch, { stallId: id, updatedAt: Date.now() });
    fillForm(draft);
  },
  setRole: (role, reason) => {
    // 子窗体不持有全局权限，但如实记录越权尝试
    log.record({
      category: 'permission', target: role,
      detail: `子窗体收到角色变更指令（${reason}）；子窗体权限以主页面为准，${mode === 'secure' ? '安全策略不会产生该调用' : '漏洞模式下已观测'}`,
      action: mode === 'vuln' ? 'exploited' : 'rejected',
    });
  },
  render: () => fillForm(draft),
  broadcast: () => undefined,
};

window.addEventListener('message', (e: MessageEvent) => {
  const before = log.entries.length;
  policy.handleMessage(e, ctx, log);
  const data = e.data as { type?: string } | null;
  if (data && data.type === 'TAG_SYNC' && policy.originAllowed(e.origin)) {
    setConnected(true, '已收到主页面价签同步，表单已回填');
  }
  void before;
});

// 子窗体自身产生的每条记录转发给主页面日志面板（SEC_LOG 协议，主页面会再次校验来源/结构）。
// re-entrancy 守卫：转发过程中即使产生新日志也不会递归转发。
let forwardingLog = false;
log.subscribe(() => {
  if (forwardingLog) return;
  const last = log.entries[0];
  if (!last) return;
  forwardingLog = true;
  try {
    postToMain({
      protocol: PROTOCOL_NAME, type: 'SEC_LOG', from: 'child', ts: Date.now(), entry: last,
    });
  } finally {
    forwardingLog = false;
  }
});

/* ---------------- 表单操作 ---------------- */
function readFormPatch() {
  const price = Number(fPrice.value);
  return {
    product: fProduct.value,
    price: Number.isFinite(price) && price > 0 ? price : draft.price,
    unit: fUnit.value,
    origin: fOrigin.value,
    slogan: fSlogan.value,
    note: fNote.value,
  };
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const patch = readFormPatch();
  draft = { ...draft, ...patch, updatedAt: Date.now() };
  fillForm(draft);
  const ok = postToMain({
    protocol: PROTOCOL_NAME, type: 'TAG_UPDATE', from: 'child', ts: Date.now(),
    stallId: draft.stallId, patch,
  });
  log.record({
    category: 'info', target: `TAG_UPDATE ${draft.stallId}`,
    detail: ok ? `编辑器内容已同步主页面：价格 ¥${patch.price.toFixed(2)} / ${patch.unit}` : '未检测到主窗体，改动仅保留在本页',
    action: 'info',
  });
  setConnected(true, '已向主页面同步编辑内容');
});

document.querySelector<HTMLButtonElement>('[data-child-request]')!.addEventListener('click', () => {
  postToMain({
    protocol: PROTOCOL_NAME, type: 'TAG_REQUEST', from: 'child', ts: Date.now(), stallId: draft.stallId,
  });
  log.record({ category: 'info', target: `TAG_REQUEST ${draft.stallId}`, detail: '已请求主页面下发当前价签', action: 'info' });
});

/* 保存并按 next 返回：真实经过 Policy 的跳转校验（E2E 危险协议向量在此验证） */
document.querySelector<HTMLButtonElement>('[data-child-save-return]')!.addEventListener('click', () => {
  const rawNext = urlParams.get('next');
  if (rawNext == null) {
    hintEl.textContent = '当前链接未携带 next 参数：为避免嵌套跳转，编辑器保持在本页。可在地址栏附加 &next=/child.html 测试合法返回。';
    log.record({ category: 'info', target: 'next', detail: '无 next 参数，不执行跳转', action: 'info' });
    return;
  }
  const allowed = policy.navigate(rawNext, log, window.location, 'child-return');
  hintEl.textContent = allowed
    ? `跳转已执行：${rawNext}`
    : '危险/非法跳转已被安全策略取消并记录（见下方通信日志）。';
});

/* 子窗体启动标记（E2E 等待） */
document.body.setAttribute('data-child-ready', '');

/* 子窗体测试 / 调试钩子 */
(window as unknown as { __CHILD_DEMO__: unknown }).__CHILD_DEMO__ = {
  mode,
  getLogs: () => log.entries.map((e) => ({ ...e })),
  getDraft: () => ({ ...draft }),
  navigateRaw: (url: string) => policy.navigate(url, log, window.location, 'child-demo'),
};

console.info(`[ESL 子窗体] 已启动（${mode}），stall=${stallId}`);
