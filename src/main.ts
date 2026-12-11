import { ScanRegistry } from './scan/scanner';
import { SortView } from './sort/view';
import './styles.css';
import { collectPerf, formatBytes, startLongTaskObserver, type PerfSnapshot } from './telemetry/perf';
import {
  CPU_PROFILES,
  DEVICES,
  LINK_PROFILES,
  loadConditions,
  saveConditions,
  type Conditions,
} from './state/conditions';

// 输入可用时刻的两个口径：脚本执行起点（导航后 performance.now 零点）与外壳首次渲染时刻。
const bootTs = performance.now();
let interactiveTs = 0;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

type Route = 'sort' | 'review';

class Shell {
  private registry: ScanRegistry;
  private content: HTMLElement;
  private scanInput: HTMLInputElement;
  private lastReceipt: HTMLElement;
  private scanStats: HTMLElement;
  private shiftInput: HTMLInputElement;
  private drawer: HTMLElement;
  private perfBody: HTMLElement;
  private conditions: Conditions;
  private sortView: SortView | null = null;
  // 复盘模块懒加载：首屏脚本图里不含复盘视图与 three.js
  private reviewModule: typeof import('./review/view') | null = null;
  private reviewView: import('./review/view').ReviewView | null = null;
  private route: Route = 'sort';
  private interactiveAt = 0;

  constructor() {
    this.conditions = loadConditions();
    const shiftId = localStorage.getItem('ws-station:shift') ?? this.defaultShift();
    this.registry = new ScanRegistry(shiftId);
    this.content = h('div', { class: 'content' });
    this.scanInput = h('input', {
      class: 'scan-input',
      type: 'text',
      placeholder: '扫码枪在此输入箱号，回车提交（复盘加载中同样有效）',
      'aria-label': '箱号录入',
      autocomplete: 'off',
      spellcheck: 'false',
    }) as HTMLInputElement;
    this.lastReceipt = h('div', { class: 'last-receipt' }, '等待扫码…');
    this.scanStats = h('div', { class: 'scan-stats' });
    this.shiftInput = h('input', { class: 'shift-input', value: shiftId, 'aria-label': '当前班次' }) as HTMLInputElement;
    this.drawer = h('aside', { class: 'drawer', hidden: '' });
    this.perfBody = h('div', { class: 'perf-body' });
  }

  private defaultShift(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `S${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-A`;
  }

  mount(root: HTMLElement): void {
    startLongTaskObserver();

    this.shiftInput.addEventListener('change', () => this.switchShift(this.shiftInput.value.trim()));
    const shiftBtn = h('button', { class: 'ghost small' }, '切换班次');
    shiftBtn.addEventListener('click', () => this.switchShift(this.shiftInput.value.trim()));

    this.scanInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      this.submitScan();
    });

    const scanBar = h('div', { class: 'scan-bar' },
      h('div', { class: 'scan-bar-left' },
        h('label', {}, '班次', this.shiftInput, shiftBtn),
        this.scanInput,
      ),
      h('div', { class: 'scan-bar-right' }, this.lastReceipt, this.scanStats),
    );

    const nav = h('nav', { class: 'topnav' },
      h('a', { href: '#/sort', class: 'nav-link', id: 'nav-sort' }, '分拣作业'),
      h('a', { href: '#/review', class: 'nav-link', id: 'nav-review' }, '三维复盘'),
      h('span', { class: 'version-badge' },
        `${__BUILD_VARIANT__} · v${__APP_VERSION__} · 复盘构建标记 ${__REVIEW_MARKER__}`),
      h('button', { class: 'ghost small', id: 'perf-toggle' }, '测量条件与资源记录'),
    );
    (nav.querySelector('#perf-toggle') as HTMLElement).addEventListener('click', () => this.toggleDrawer());

    this.buildDrawer();

    root.append(
      h('header', {}, nav, scanBar),
      this.content,
      this.drawer,
      h('footer', { class: 'boot-line', id: 'boot-line' }),
    );

    this.interactiveAt = performance.now();
    interactiveTs = this.interactiveAt;
    this.routeFromHash();
    window.addEventListener('hashchange', () => this.routeFromHash());

    const bootLine = document.getElementById('boot-line')!;
    bootLine.textContent =
      `本次访问：脚本启动 +${bootTs.toFixed(1)}ms · 输入可用（扫码框可输入）+${this.interactiveAt.toFixed(1)}ms · ` +
      `绝对时刻 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
    this.scanInput.focus();
    this.updateScanStats();

    // 暴露给端到端测量脚本读取
    Object.assign(window, {
      __WS_STATION__: {
        bootTs,
        interactiveTs,
        submit: (raw: string) => this.programmaticSubmit(raw),
        getP95: () => this.registry.active.tracker.percentile(95),
        getSamples: () => this.registry.active.tracker.count,
        shiftId: () => this.registry.active.shiftId,
        lastReceipt: () => this.registry.active.last,
        variant: __BUILD_VARIANT__,
        version: __APP_VERSION__,
        reviewMarker: __REVIEW_MARKER__,
      },
    });
  }

  private buildDrawer(): void {
    const c = this.conditions;
    const deviceSel = h('select', { id: 'c-device' }) as HTMLSelectElement;
    for (const d of DEVICES) deviceSel.append(h('option', { value: d }, d));
    deviceSel.value = c.device;
    const linkSel = h('select', { id: 'c-link' }) as HTMLSelectElement;
    for (const [k, p] of Object.entries(LINK_PROFILES)) linkSel.append(h('option', { value: k }, p.label));
    linkSel.value = c.linkProfile;
    const cpuSel = h('select', { id: 'c-cpu' }) as HTMLSelectElement;
    for (const p of CPU_PROFILES) cpuSel.append(h('option', { value: p }, p));
    cpuSel.value = c.cpuThrottle;
    const note = h('textarea', { id: 'c-note', rows: '3', placeholder: '测量备注，例如小屏位置 / 现场位置' }) as HTMLTextAreaElement;
    note.value = c.note;
    const save = h('button', { class: 'primary small' }, '保存条件（跨版本保留）');
    save.addEventListener('click', () => {
      this.conditions = {
        device: deviceSel.value,
        linkProfile: linkSel.value,
        cpuThrottle: cpuSel.value,
        note: note.value,
        updatedAt: Date.now(),
      };
      saveConditions(this.conditions);
      save.textContent = '已保存 ✓';
      setTimeout(() => (save.textContent = '保存条件（跨版本保留）'), 1500);
    });

    const close = h('button', { class: 'ghost small' }, '关闭');
    close.addEventListener('click', () => (this.drawer.hidden = true));
    const refresh = h('button', { class: 'ghost small' }, '刷新资源记录');
    refresh.addEventListener('click', () => this.renderPerf());

    this.drawer.append(
      h('div', { class: 'drawer-head' }, h('h3', {}, '测量条件与浏览器资源记录'), close),
      h('div', { class: 'cond-grid' },
        h('label', {}, '设备', deviceSel),
        h('label', {}, '链路画像', linkSel),
        h('label', {}, 'CPU 节流', cpuSel),
      ),
      h('label', {}, '备注', note),
      save,
      h('hr'),
      h('div', { class: 'perf-actions' }, h('h3', {}, '浏览器资源记录（Performance API）'), refresh),
      this.perfBody,
    );
  }

  private toggleDrawer(): void {
    this.drawer.hidden = !this.drawer.hidden;
    if (!this.drawer.hidden) this.renderPerf();
  }

  private renderPerf(): void {
    const snap: PerfSnapshot = collectPerf();
    const scripts = snap.resources.filter((r) => r.initiator === 'script' || r.name.endsWith('.js'));
    const isReviewAsset = (name: string) => {
      const file = name.split('/').pop() ?? '';
      return /three|worker|review/i.test(file) || file.startsWith('view-');
    };
    const entryScripts = scripts.filter((r) => !isReviewAsset(r.name));
    const entryTransfer = entryScripts.reduce((s, r) => s + r.transferSize, 0);

    const rows = snap.resources.map((r) =>
      h('tr', {},
        h('td', {}, r.name.split('/').pop() ?? r.name),
        h('td', {}, r.initiator),
        h('td', {}, `${r.durationMs.toFixed(1)} ms`),
        h('td', {}, formatBytes(r.transferSize)),
        h('td', {}, formatBytes(r.decodedSize)),
        h('td', {}, r.protocol),
      ),
    );

    this.perfBody.replaceChildren();
    this.perfBody.append(
      h('div', { class: 'perf-summary' },
        h('div', {}, `资源总数：${snap.resources.length}`),
        h('div', {}, `总传输（含数据）：${formatBytes(snap.totalTransfer)}`),
        h('div', {}, `首屏脚本压缩传输：${formatBytes(entryTransfer)}（限制 100 KB）`),
        h('div', {}, `解码后总量：${formatBytes(snap.totalDecoded)}`),
        h('div', {}, `长任务：${snap.longTasks} 次，最长 ${snap.longTaskMaxMs} ms`),
        h('div', {}, snap.paint?.fcp !== undefined ? `FCP：${snap.paint.fcp} ms` : 'FCP：—'),
        h('div', {}, snap.navTiming
          ? `DOMContentLoaded ${snap.navTiming.domContentLoaded} ms · load ${snap.navTiming.loadEvent} ms`
          : '导航计时：—'),
        h('div', { class: 'entry-note' },
          '首屏期间复盘脚本（three / review chunk / 解析 worker）与复盘数据流应均为 0 条；进入复盘后才出现。'),
      ),
      h('table', { class: 'perf-table' },
        h('thead', {}, h('tr', {},
          ...['资源', '类型', '耗时', '线上传输', '解码体积', '协议'].map((t) => h('th', {}, t)),
        )),
        h('tbody', {}, ...rows),
      ),
    );
  }

  private switchShift(shiftId: string): void {
    if (!shiftId) return;
    this.registry.switchShift(shiftId);
    localStorage.setItem('ws-station:shift', shiftId);
    this.shiftInput.value = shiftId;
    this.lastReceipt.textContent = '等待扫码…';
    this.updateScanStats();
    this.sortView?.refresh();
    this.scanInput.focus();
  }

  private submitScan(): void {
    const raw = this.scanInput.value;
    if (!raw.trim()) return;
    const t0 = performance.now();
    const pieces = raw.split(/\s+/).filter(Boolean);
    const session = this.registry.active;
    let last = null as ReturnType<typeof session.submit> | null;
    for (const p of pieces) last = session.submit(p);
    this.scanInput.value = '';
    if (last) {
      this.lastReceipt.className = `last-receipt ${last.accepted ? 'ok' : 'bad'}`;
      this.lastReceipt.textContent = last.accepted
        ? `${last.boxId} → 滑槽 ${last.chute}（班次 ${last.shiftId} #${last.seq}）`
        : `${last.boxId} 拒收：${last.reason}（班次 ${last.shiftId}）`;
    }
    this.sortView?.refresh();
    // 双 rAF：回执行实际完成绘制后再停表，口径 = 录入到“可见”
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        session.tracker.record(performance.now() - t0);
        this.updateScanStats();
      }),
    );
    this.scanInput.focus();
  }

  /** 自动化测量用：模拟一次扫码枪回车，返回渲染完成后的延迟 Promise */
  private programmaticSubmit(raw: string): Promise<number> {
    this.scanInput.value = raw;
    const t0 = performance.now();
    this.submitScan();
    return new Promise((resolve) => {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => resolve(performance.now() - t0)),
      );
    });
  }

  private updateScanStats(): void {
    const t = this.registry.active.tracker;
    const p95 = t.percentile(95);
    this.scanStats.textContent =
      `录入→可见 P95 ${p95 === null ? '—' : p95.toFixed(1) + ' ms'} · 样本 ${t.count}` +
      ` · 当前班次 ${this.registry.active.shiftId}`;
  }

  private routeFromHash(): void {
    const route: Route = location.hash.startsWith('#/review') ? 'review' : 'sort';
    if (route === this.route && (this.sortView || this.reviewView)) return;
    this.route = route;
    document.getElementById('nav-sort')?.classList.toggle('active', route === 'sort');
    document.getElementById('nav-review')?.classList.toggle('active', route === 'review');
    if (route === 'sort') void this.showSort();
    else void this.showReview();
    this.scanInput.focus();
  }

  private showSort(): void {
    this.reviewView?.dispose();
    this.reviewView = null;
    if (!this.sortView) this.sortView = new SortView(this.registry);
    this.content.replaceChildren(this.sortView.root);
  }

  private async showReview(): Promise<void> {
    this.sortView?.refresh();
    if (!this.reviewModule) {
      // 动态导入触发 review chunk + three chunk + worker 的按需请求
      this.reviewModule = await import('./review/view');
    }
    this.reviewView?.dispose();
    this.reviewView = new this.reviewModule.ReviewView();
    this.content.replaceChildren(this.reviewView.root);
  }
}

new Shell().mount(document.getElementById('app')!);
