import { READING_GROUPS, getGroup, type GroupId } from './readings/data';
import { formatFixed } from './readings/format';
import { collectPerf, perfMark, perfMeasure } from './perf';
import type { ManualDrawerHandle } from './manual/manual-panel';

export type BuildVariant = 'lazy' | 'bundle-all';

/** 手册模块在页面侧只需要这一个挂载函数（结构化类型，兼容动态 import 命名空间）。 */
export interface ManualApi {
  mountManualDrawer: (
    host: HTMLElement,
    options?: { onClose?: () => void },
  ) => ManualDrawerHandle;
}

export interface LabPageOptions {
  variant: BuildVariant;
  /** 优化版：动态导入手册模块（产出独立 chunk）。 */
  loadManual?: () => Promise<ManualApi>;
  /** 对照版：入口静态导入的手册模块（已在首包内）。 */
  manualApi?: ManualApi;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean> = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key === 'class') node.className = String(value);
    else if (key === 'text') node.textContent = String(value);
    else node.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child == null) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

const VARIANT_COPY: Record<
  BuildVariant,
  { badge: string; snippet: string; note: string }
> = {
  lazy: {
    badge: '优化构建 · 手册按需加载（独立 chunk）',
    snippet: "const api = await import('./manual');\napi.mountManualDrawer(host);",
    note: '首屏只加载读数页代码；700 条手册规则在首次点击“打开换算手册”时才请求。',
  },
  'bundle-all': {
    badge: '对照构建 · 整本手册已进首包',
    snippet: "import * as manualApi from './manual';\n// 入口静态依赖，手册随首屏 JS 一起下载、解析、执行",
    note: '仅入口改成静态 import 这一处写法，手册数据与面板被 Rollup 合进首屏入口包。',
  },
};

export function mountLabPage(root: HTMLElement, options: LabPageOptions): void {
  const state: { groupId: GroupId; unitCode: string } = {
    groupId: 'temperature',
    unitCode: READING_GROUPS[0].units[0].code,
  };

  // ---------- 骨架 ----------
  const variantCopy = VARIANT_COPY[options.variant];

  const variantBadge = h('span', {
    class: `variant-badge variant-${options.variant}`,
    'data-testid': 'variant-badge',
    'data-variant': options.variant,
    text: variantCopy.badge,
  });

  const openManualButton = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-primary manual-open-btn',
      'data-testid': 'open-manual',
      'data-state': 'idle',
    },
    '📖 打开换算手册',
  );

  const faultState = h('span', { class: 'fault-state', 'data-testid': 'fault-state', text: '故障开关：未探测' });
  const faultBar = h(
    'div',
    { class: 'fault-bar', 'data-testid': 'fault-bar' },
    h('span', { class: 'fault-bar-label' }, '演示故障注入（只作用于手册资源，不影响读数）：'),
    h(
      'button',
      { type: 'button', class: 'btn btn-mini btn-warn', 'data-testid': 'fault-on' },
      '让手册资源加载失败',
    ),
    h(
      'button',
      { type: 'button', class: 'btn btn-mini', 'data-testid': 'fault-off' },
      '恢复手册资源',
    ),
    faultState,
  );

  const tabsEl = h('div', { class: 'group-tabs', role: 'tablist', 'data-testid': 'group-tabs' });
  const groupDesc = h('p', { class: 'group-desc', 'data-testid': 'group-description' });
  const unitChipsEl = h('div', { class: 'unit-chips', 'data-testid': 'unit-chips', role: 'group', 'aria-label': '显示单位' });
  const tableHost = h('div', { class: 'table-wrap' });
  const roundingHost = h('div', { class: 'rounding-grid', 'data-testid': 'rounding-grid' });

  const readingsCard = h(
    'section',
    { class: 'card readings-card', 'data-testid': 'readings-main' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, '化验读数'), tabsEl),
    groupDesc,
    unitChipsEl,
    tableHost,
    h(
      'section',
      { class: 'rounding-card', 'data-testid': 'rounding-card' },
      h('h3', { class: 'rounding-title' }, '精度与显示舍入示例'),
      h('p', { class: 'rounding-sub' }, '显示值按所选小数位四舍五入并补零；以下示例与当前量纲数据同源。'),
      roundingHost,
    ),
  );

  const importSnippet = h('code', { class: 'snippet-code', 'data-testid': 'import-snippet', text: variantCopy.snippet });
  const sideCard = h(
    'aside',
    { class: 'card side-card', 'data-testid': 'side-card' },
    h('h2', { class: 'card-title' }, '这个页面在核对什么'),
    h(
      'ul',
      { class: 'demo-points' },
      h('li', {}, '本地内置温度、长度两组假读数，可切换量纲与显示单位。'),
      h('li', {}, '每条读数带仪器与精度，展示舍入、补零与跨单位换算。'),
      h('li', {}, '换算手册可展开检索 700 条规则；手册打开前后主读数 DOM 不变。'),
      h('li', {}, '两种构建只差“手册的依赖写法”，可用真实浏览器核对发布包与开销。'),
    ),
    h('div', { class: 'snippet-block' }, h('div', { class: 'snippet-label' }, '本次构建的入口写法'), h('pre', { class: 'snippet-pre' }, importSnippet)),
    h('p', { class: 'variant-note', 'data-testid': 'variant-note', text: variantCopy.note }),
    h(
      'div',
      { class: 'doc-hint' },
      h('strong', {}, '自动化核对：'),
      '运行 npm run measure 会用系统 Chrome 跑两种生产构建，记录首屏 / 首次开手册的请求字节与脚本执行，并输出 report/measurement-report.md。',
    ),
  );

  const manualHost = h('div', { 'data-testid': 'manual-host' });

  const page = h(
    'div',
    { class: 'lab-page', 'data-testid': 'readings-page', 'data-variant': options.variant },
    h(
      'header',
      { class: 'topbar' },
      h(
        'div',
        { class: 'brand' },
        h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, '验'),
        h(
          'div',
          {},
          h('h1', { class: 'app-title' }, '内部化验读数台'),
          h('p', { class: 'app-subtitle' }, 'Lab Reading Console · 读数 / 精度舍入 / 单位换算手册（本地演示数据）'),
        ),
      ),
      h('div', { class: 'topbar-actions' }, variantBadge, openManualButton),
    ),
    faultBar,
    h('main', { class: 'layout' }, readingsCard, sideCard),
    h(
      'footer',
      { class: 'page-footer' },
      '数据均为本地虚构读数，仅用于演示打包与加载策略；手册规则为演示用内部规程样例。',
    ),
    manualHost,
  );
  root.appendChild(page);

  // ---------- 读数渲染 ----------
  function currentGroup() {
    return getGroup(state.groupId);
  }
  function currentUnit() {
    const group = currentGroup();
    return group.units.find((u) => u.code === state.unitCode) ?? group.units[0];
  }

  function renderTabs(): void {
    tabsEl.replaceChildren();
    for (const group of READING_GROUPS) {
      const active = group.id === state.groupId;
      const tab = h(
        'button',
        {
          type: 'button',
          class: 'group-tab' + (active ? ' is-active' : ''),
          role: 'tab',
          'aria-selected': String(active),
          'data-testid': `group-tab-${group.id}`,
          'data-group': group.id,
          text: group.label,
        },
      );
      tab.addEventListener('click', () => switchGroup(group.id));
      tabsEl.appendChild(tab);
    }
  }

  function renderUnitChips(): void {
    const group = currentGroup();
    groupDesc.textContent = `${group.description} 基准单位：${group.baseUnitLabel}。`;
    unitChipsEl.replaceChildren();
    for (const unit of group.units) {
      const active = unit.code === state.unitCode;
      const chip = h(
        'button',
        {
          type: 'button',
          class: 'unit-chip' + (active ? ' is-active' : ''),
          'aria-pressed': String(active),
          'data-testid': `unit-chip-${unit.code}`,
          'data-unit': unit.code,
          text: `${unit.symbol} ${unit.name}（${unit.digits} 位）`,
        },
      );
      chip.addEventListener('click', () => {
        if (state.unitCode === unit.code) return;
        state.unitCode = unit.code;
        renderUnitChips();
        renderTable();
      });
      unitChipsEl.appendChild(chip);
    }
  }

  function renderTable(): void {
    const group = currentGroup();
    const unit = currentUnit();

    const head = h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', { scope: 'col' }, '记录号'),
        h('th', { scope: 'col' }, '样品编号'),
        h('th', { scope: 'col' }, '检测项目'),
        h('th', { scope: 'col' }, '仪器 / 工位'),
        h('th', { scope: 'col' }, '时间'),
        h('th', { scope: 'col', class: 'num-col' }, `原始读数（${group.baseUnitLabel}）`),
        h('th', { scope: 'col', class: 'num-col', 'data-testid': 'display-head' }, `显示值（${unit.symbol} · ${unit.digits} 位小数）`),
        h('th', { scope: 'col' }, '备注'),
      ),
    );

    const bodyRows = group.records.map((record) => {
      const converted = unit.fromBase(record.baseValue);
      const display = formatFixed(converted, unit.digits);
      const rawText = String(record.baseValue);
      return h(
        'tr',
        { 'data-record-id': record.id },
        h('td', { class: 'mono' }, record.id),
        h('td', { class: 'mono' }, record.sample),
        h('td', {}, record.item),
        h('td', {}, record.instrument),
        h('td', { class: 'mono' }, record.measuredAt),
        h('td', { class: 'num-col mono', 'data-testid': 'raw-value' }, `${rawText} ${group.id === 'temperature' ? '°C' : 'mm'}`),
        h(
          'td',
          { class: 'num-col mono display-cell', 'data-testid': 'reading-display', 'data-record': record.id, 'data-unit': unit.code, 'data-value': display },
          `${display} ${unit.symbol}`,
        ),
        h('td', { class: 'remark' }, record.remark ?? '—'),
      );
    });

    const table = h(
      'table',
      { class: 'readings-table', 'data-testid': 'readings-table' },
      head,
      h('tbody', {}, ...bodyRows),
    );
    tableHost.replaceChildren(table);
  }

  function renderRounding(): void {
    const group = currentGroup();
    roundingHost.replaceChildren();
    for (const demo of group.roundingDemos) {
      const output = formatFixed(demo.raw, demo.digits);
      roundingHost.appendChild(
        h(
          'div',
          { class: 'rounding-demo', 'data-testid': 'rounding-demo', 'data-raw': String(demo.raw), 'data-digits': String(demo.digits) },
          h('div', { class: 'rounding-formula mono' }, `${demo.raw}  →  ${output}`),
          h('div', { class: 'rounding-meta' }, `保留 ${demo.digits} 位小数`),
          h('p', { class: 'rounding-note' }, demo.note),
          h('span', { class: 'rounding-output', 'data-testid': 'rounding-output', text: output }),
        ),
      );
    }
  }

  function switchGroup(id: GroupId): void {
    if (state.groupId === id) return;
    state.groupId = id;
    state.unitCode = getGroup(id).units[0].code;
    renderTabs();
    renderUnitChips();
    renderTable();
    renderRounding();
  }

  renderTabs();
  renderUnitChips();
  renderTable();
  renderRounding();

  // ---------- 故障注入开关（与静态服务器 / Vite 插件同一契约） ----------
  async function postFault(action: 'on' | 'off'): Promise<void> {
    faultState.textContent = `故障开关：切换中（${action}）…`;
    try {
      const res = await fetch(`/__fault/${action}`, { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { fault?: boolean };
      faultState.textContent = data.fault ? '故障开关：已开启（手册资源将 404）' : '故障开关：已恢复';
      faultState.classList.toggle('is-fault', Boolean(data.fault));
      faultBar.dataset.fault = data.fault ? 'on' : 'off';
    } catch {
      faultState.textContent = '故障开关：当前服务器不支持（请用 npm run serve:opt 或 npm run dev）';
      faultState.classList.add('is-unknown');
    }
  }
  faultBar.querySelector<HTMLButtonElement>('[data-testid="fault-on"]')!.addEventListener('click', () => void postFault('on'));
  faultBar.querySelector<HTMLButtonElement>('[data-testid="fault-off"]')!.addEventListener('click', () => void postFault('off'));
  fetch('/__fault/state')
    .then((r) => (r.ok ? r.json() : null))
    .then((data: { fault?: boolean } | null) => {
      if (!data) return;
      faultState.textContent = data.fault ? '故障开关：已开启（手册资源将 404）' : '故障开关：正常';
      faultState.classList.toggle('is-fault', Boolean(data.fault));
      faultBar.dataset.fault = data.fault ? 'on' : 'off';
    })
    .catch(() => {
      faultState.textContent = '故障开关：本环境无注入端点（测量脚本会直接控制服务器）';
    });

  // ---------- 手册打开：懒加载 / 静态 / 失败重试 ----------
  let drawer: ManualDrawerHandle | null = null;
  let errorOverlay: HTMLElement | null = null;
  let opening = false;

  function clearErrorOverlay(): void {
    errorOverlay?.remove();
    errorOverlay = null;
  }

  function showManualError(err: unknown): void {
    clearErrorOverlay();
    const message = err instanceof Error ? err.message : String(err);

    const retryButton = h(
      'button',
      { type: 'button', class: 'btn btn-primary', 'data-testid': 'manual-retry' },
      '重新加载手册',
    );
    const closeErrorButton = h(
      'button',
      { type: 'button', class: 'icon-btn', 'data-testid': 'manual-error-close', 'aria-label': '关闭错误提示' },
      '✕',
    );

    const overlay = h(
      'div',
      { class: 'manual-overlay is-open', 'data-testid': 'manual-overlay', 'data-state': 'error' },
      h(
        'aside',
        { class: 'manual-drawer manual-error-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': '手册加载失败', 'data-testid': 'manual-drawer', 'data-state': 'error' },
        h(
          'header',
          { class: 'manual-header' },
          h('div', { class: 'manual-header-text' }, h('h2', { class: 'manual-title' }, '换算手册')),
          closeErrorButton,
        ),
        h(
          'div',
          { class: 'manual-error', 'data-testid': 'manual-error' },
          h('div', { class: 'manual-error-icon', 'aria-hidden': 'true' }, '⚠'),
          h('h3', {}, '手册资源加载失败'),
          h('p', { class: 'manual-error-detail', 'data-testid': 'manual-error-detail', text: message }),
          h('p', { class: 'manual-error-hint' }, '读数切换与舍入显示不受影响。可关闭本提示继续操作读数；服务器恢复后点击重试即可打开手册。'),
          retryButton,
        ),
      ),
    );

    const close = (): void => {
      clearErrorOverlay();
      openManualButton.focus({ preventScroll: true });
    };
    closeErrorButton.addEventListener('click', close);
    retryButton.addEventListener('click', () => {
      clearErrorOverlay();
      void openManual();
    });
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        close();
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);

    manualHost.appendChild(overlay);
    errorOverlay = overlay;
    retryButton.focus({ preventScroll: true });
  }

  async function openManual(): Promise<void> {
    if (opening) return;
    opening = true;
    openManualButton.disabled = true;
    openManualButton.dataset.state = 'loading';
    perfMark('manual:open:start');
    try {
      let api: ManualApi | undefined = options.manualApi;
      if (!api) {
        if (!options.loadManual) throw new Error('当前构建未提供手册加载器');
        api = await options.loadManual();
      }
      clearErrorOverlay();
      if (!drawer) {
        drawer = api.mountManualDrawer(manualHost, {
          onClose: () => openManualButton.focus({ preventScroll: true }),
        });
      }
      drawer.open();
      perfMark('manual:open:rendered');
      perfMeasure('manual-open-total', 'manual:open:start');
    } catch (err) {
      perfMark('manual:open:error');
      perfMeasure('manual-open-failed', 'manual:open:start');
      showManualError(err);
    } finally {
      opening = false;
      openManualButton.disabled = false;
      openManualButton.dataset.state = 'idle';
    }
  }

  openManualButton.addEventListener('click', () => void openManual());

  // ---------- 测试 / 核对钩子 ----------
  window.__LAB_READY__ = true;
  window.__LAB_VARIANT__ = options.variant;
  window.__LAB_PERF__ = collectPerf;
  window.__LAB_READINGS_SNAPSHOT__ = () => tableHost.querySelector('[data-testid="readings-table"]')?.textContent ?? '';

  perfMark('lab:first-render');
  perfMeasure('lab-entry-to-first-render', 'lab:entry:start');
}
