import { DEFAULT_LEFT_ARCHIVE } from '../config';
import { loadArchiveIndex } from '../data/ArchiveRepository';
import { activity } from '../net/activity';
import { MARKS, markOnce, afterPaint } from '../perf';
import { compareHash, defaultCompareHash, docHash, parseHash, subscribeRoute, type Route } from '../router';
import type { ArchiveIndex, SlotId } from '../types';
import { h, svgIcon } from './dom';
import { PaneView } from './PaneView';

/** 工作台：顶栏 + 双栏网格（或单份直达）。
 *  路由只决定“初始打开哪两份档案 / 是否单份”；关闭后空槽位的重开是
 *  工作台本地状态，不触发路由重建，因此不会影响另一栏正在进行的下载。 */
export class Workbench {
  private readonly app: HTMLElement;
  private readonly grid: HTMLElement;
  private readonly pill: HTMLElement;
  private readonly pillText: HTMLElement;
  private readonly scaleBadge: HTMLElement;
  private readonly navCompare: HTMLAnchorElement;
  private readonly navDoc: HTMLAnchorElement;

  private route: Route;
  private index: ArchiveIndex | null = null;
  private panes: PaneView[] = [];
  private readonly paneBySlot = new Map<SlotId, PaneView>();

  constructor() {
    const app = document.getElementById('app');
    if (!app) throw new Error('缺少 #app 挂载点');
    this.app = app;

    // 规范化空 hash 为默认并排路由（replace 不新增历史条目）
    if (!window.location.hash || window.location.hash === '#' || window.location.hash === '#/') {
      window.history.replaceState(null, '', defaultCompareHash());
    }

    this.route = parseHash();

    this.pillText = h('span', { text: '高精度表按需加载 · 空闲' });
    this.pill = h('div', {
      class: 'activity-pill is-idle',
      dataset: { testid: 'activity-pill' },
      attrs: { title: '所有高精度表下载与重试的实时活动计数' },
      children: [h('span', { class: 'activity-dot' }), this.pillText],
    });

    this.scaleBadge = h('span', {
      class: 'scale-badge',
      dataset: { testid: 'scale-badge' },
      text: '固定夹具：2 档案 · 8 张高精度表 · 2600×1800',
    });

    this.navCompare = h('a', {
      dataset: { testid: 'nav-compare' },
      attrs: { href: defaultCompareHash() },
      children: [svgIcon('M3 5h8v14H3zM13 5h8v14h-8z'), '并排审查'],
    }) as HTMLAnchorElement;

    this.navDoc = h('a', {
      dataset: { testid: 'nav-doc' },
      attrs: { href: docHash(DEFAULT_LEFT_ARCHIVE) },
      children: [svgIcon('M7 3h7l5 5v13H7zM14 3v5h5'), '单份直达'],
    }) as HTMLAnchorElement;

    const topbar = h('header', {
      class: 'topbar',
      children: [
        h('div', {
          class: 'brand',
          children: [
            h('div', {
              class: 'brand-mark',
              innerHTML:
                '<svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">' +
                '<rect width="32" height="32" rx="7" fill="#7dd3fc" opacity="0.18"/>' +
                '<path d="M9 9h14v3H9zM9 15h14v2.4H9zM9 19.6h10v2.4H9z" fill="#7dd3fc"/></svg>',
            }),
            h('div', {
              class: 'brand-text',
              children: [
                h('span', { class: 'brand-title', text: '离线档案预览台' }),
                h('span', { class: 'brand-sub', text: '双手册并排 · 比例/位置/页码各自独立 · 高精度表按需取' }),
              ],
            }),
          ],
        }),
        h('nav', { class: 'topnav', attrs: { 'aria-label': '视图切换' }, children: [this.navCompare, this.navDoc] }),
        h('span', { class: 'topbar-spacer' }),
        this.scaleBadge,
        this.pill,
      ],
    });

    this.grid = h('main', {
      class: 'workspace',
      dataset: { testid: 'workspace' },
      attrs: { 'aria-label': '档案阅读工作区' },
    });

    this.app.replaceChildren(topbar, this.grid);

    subscribeRoute(() => this.applyRoute());
    activity.subscribe(() => this.renderActivityPill());
    this.renderActivityPill();

    void loadArchiveIndex()
      .then((index) => {
        this.index = index;
        const f = index.fixture;
        this.scaleBadge.textContent = `固定夹具：${f.archives} 档案 · ${f.archives * f.tablesPerArchive} 张高精度表 · ${f.imageWidth}×${f.imageHeight}`;
      })
      .catch(() => {
        /* 顶栏徽章保持默认文案 */
      });

    this.applyRoute();
    void afterPaint().then(() => markOnce(MARKS.workbenchReady));
  }

  paneViews(): PaneView[] {
    return this.panes;
  }

  // ------------------------------------------------------------- 路由

  private applyRoute(): void {
    this.route = parseHash();
    this.teardownPanes();
    this.grid.replaceChildren();
    this.grid.className = 'workspace' + (this.route.kind === 'doc' ? ' is-single' : '');

    if (this.route.kind === 'doc') {
      this.mountPane('single', 'solo', this.route.id, false);
    } else if (this.route.kind === 'compare') {
      this.mountPane('left', 'a', this.route.left, true);
      this.mountPane('right', 'b', this.route.right, true);
    } else {
      this.grid.appendChild(this.buildUnknownRoute(this.route.hash));
    }

    this.updateNavCurrent();
  }

  private mountPane(
    slot: SlotId,
    accent: 'a' | 'b' | 'solo',
    archiveId: string,
    showClose: boolean,
  ): PaneView {
    const pane = new PaneView({
      slot,
      accent,
      archiveId,
      showClose,
      onClose: () => this.closeSlot(slot),
      onSwitchArchive: (nextId) => this.switchArchive(slot, nextId),
    });
    this.panes.push(pane);
    this.paneBySlot.set(slot, pane);
    this.grid.appendChild(pane.root);
    return pane;
  }

  private switchArchive(slot: SlotId, archiveId: string): void {
    const route = this.route;
    if (route.kind === 'doc') {
      const hash = docHash(archiveId);
      if (window.location.hash !== hash) window.location.hash = hash;
      else this.applyRoute();
      return;
    }
    if (route.kind === 'compare') {
      const hash =
        slot === 'left'
          ? compareHash(archiveId, route.right)
          : compareHash(route.left, archiveId);
      if (window.location.hash !== hash) window.location.hash = hash;
      else this.applyRoute();
    }
  }

  /** 关闭某个并排槽位：先用空槽替换根节点，再销毁窗格
   *  （dispose 会中止全部表格请求/重试定时器并断开观察器）。
   *  注意顺序：必须先 replaceWith 再 dispose，因为 dispose 内的 root.remove()
   *  会让根节点脱离文档，之后再 replaceWith 将无处插入。 */
  private closeSlot(slot: SlotId): void {
    const pane = this.paneBySlot.get(slot);
    if (!pane) return;
    const emptySlot = this.buildEmptySlot(slot);
    pane.root.replaceWith(emptySlot);
    pane.dispose();
    this.paneBySlot.delete(slot);
    this.panes = this.panes.filter((p) => p !== pane);
  }

  /** 从空槽重新打开档案：本地替换，不碰路由，因此另一栏状态与下载不受影响。 */
  private openSlot(slot: SlotId, archiveId: string, emptyNode: HTMLElement): void {
    const accent = slot === 'left' ? 'a' : 'b';
    const pane = new PaneView({
      slot,
      accent,
      archiveId,
      showClose: true,
      onClose: () => this.closeSlot(slot),
      onSwitchArchive: (nextId) => this.switchArchive(slot, nextId),
    });
    this.panes.push(pane);
    this.paneBySlot.set(slot, pane);
    emptyNode.replaceWith(pane.root);
  }

  private teardownPanes(): void {
    for (const pane of this.panes) pane.dispose();
    this.panes = [];
    this.paneBySlot.clear();
  }

  private updateNavCurrent(): void {
    const isCompare = this.route.kind === 'compare';
    const isDoc = this.route.kind === 'doc';
    this.navCompare.setAttribute('aria-current', isCompare ? 'page' : 'false');
    this.navDoc.setAttribute('aria-current', isDoc ? 'page' : 'false');
  }

  // ------------------------------------------------------------- 空槽/异常

  private buildEmptySlot(slot: SlotId): HTMLElement {
    const sideName = slot === 'left' ? '左栏' : '右栏';
    const pickerHost = h('div', { class: 'open-archive-grid', dataset: { testid: 'open-archive-grid' } });

    const node = h('div', {
      class: 'empty-slot',
      dataset: { testid: 'empty-slot', slot },
      children: [
        h('div', {
          class: 'empty-icon',
          children: [svgIcon('M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 5v14M16 5v14')],
        }),
        h('h2', { class: 'empty-title', text: `${sideName}档案已关闭` }),
        h('p', {
          class: 'empty-desc',
          text: '关闭时已中止这份档案尚未完成的高精度表下载。选择下面的档案重新打开，会恢复它自己的比例、位置和页码，与另一栏互不影响。',
        }),
        pickerHost,
      ],
    });

    const renderButtons = (index: ArchiveIndex) => {
      pickerHost.replaceChildren();
      for (const entry of index.archives) {
        pickerHost.appendChild(
          h('button', {
            class: 'open-archive-btn',
            type: 'button',
            dataset: { testid: 'open-archive', archive: entry.id, slot },
            children: [
              h('span', { class: 'oa-title', text: entry.title }),
              h('span', { class: 'oa-code', text: `${entry.code} · 点击打开到${sideName}` }),
            ],
            events: {
              click: () => this.openSlot(slot, entry.id, node),
            },
          }),
        );
      }
    };

    if (this.index) renderButtons(this.index);
    else void loadArchiveIndex().then(renderButtons).catch(() => {
      pickerHost.appendChild(
        h('p', { class: 'empty-desc', text: '档案索引暂时无法读取，请刷新页面重试。' }),
      );
    });

    return node;
  }

  private buildUnknownRoute(hash: string): HTMLElement {
    return h('div', {
      class: 'empty-slot',
      dataset: { testid: 'unknown-route' },
      style: { gridColumn: '1 / -1' },
      children: [
        h('div', { class: 'empty-icon', children: [svgIcon('M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z')] }),
        h('h2', { class: 'empty-title', text: '无法识别的直达地址' }),
        h('p', { class: 'empty-desc', text: `路由「${hash}」不是有效的档案地址。` }),
        h('a', { class: 'primary-btn', attrs: { href: defaultCompareHash() }, text: '返回默认并排审查' }),
      ],
    });
  }

  // ------------------------------------------------------------- 活动指示

  private renderActivityPill(): void {
    const snap = activity.snapshot();
    this.pill.classList.remove('is-active', 'is-retry', 'is-idle');
    if (snap.pendingRetries > 0) {
      this.pill.classList.add('is-retry');
      this.pillText.textContent = `临时失败自动重试中 · ${snap.pendingRetries}`;
    } else if (snap.activeLoads > 0) {
      this.pill.classList.add('is-active');
      this.pillText.textContent = `高精度表下载中 · ${snap.activeLoads}`;
    } else {
      this.pill.classList.add('is-idle');
      this.pillText.textContent = '高精度表按需加载 · 后台空闲';
    }
  }
}
