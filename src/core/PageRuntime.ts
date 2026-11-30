import type {
  ControlDef,
  FocusSnapshot,
  KeyAction,
  LandmarkRole,
  PracticeConfig,
  RegionDef,
  StepOutcome,
} from './types';

export interface ActionFrame {
  action: KeyAction;
  before: FocusSnapshot;
  after: FocusSnapshot;
  outcome: StepOutcome;
  skippedControlIds: string[];
  stateChanged: boolean;
  fallbackNote?: string;
  at: number;
}

interface RegionView {
  id: string;
  label: string;
  role: LandmarkRole;
}

/**
 * 练习页运行时：在内存中模拟 DOM 的可聚焦性、Tab 顺序、分区与弹窗栈，
 * 不依赖真实 DOM，因此同一套引擎可在 React 与 Vitest 中复用。
 */
export class PageRuntime {
  readonly config: PracticeConfig;
  private openDialogStack: string[] = [];
  private removedIds = new Set<string>();
  private hiddenIds = new Set<string>();
  /** 每个弹窗的触发控件，用于关闭时归还焦点 */
  private triggerByDialog = new Map<string, string>();
  private focusId: string | null = null;
  private version = 0;
  private listeners = new Set<() => void>();
  /** 手动探索时的动作帧记录（运行验收时另由 runner 产出正式记录） */
  private frameLog: ActionFrame[] = [];

  constructor(config: PracticeConfig) {
    this.config = config;
  }

  // ---- 订阅（useSyncExternalStore） ----
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): number => this.version;

  private bump(): void {
    this.version += 1;
    this.listeners.forEach((fn) => fn());
  }

  // ---- 状态查询 ----
  getFocusId(): string | null {
    return this.focusId;
  }

  getOpenDialogs(): string[] {
    return [...this.openDialogStack];
  }

  getRemovedIds(): string[] {
    return [...this.removedIds];
  }

  getHiddenIds(): string[] {
    return [...this.hiddenIds];
  }

  getFrames(): ActionFrame[] {
    return this.frameLog;
  }

  getControl(id: string): ControlDef | undefined {
    return this.config.controls.find((c) => c.id === id);
  }

  getRegion(id: string | null): RegionDef | undefined {
    if (!id) return undefined;
    return this.config.regions.find((r) => r.id === id);
  }

  isControlAvailable(control: ControlDef): boolean {
    if (this.removedIds.has(control.id) || this.hiddenIds.has(control.id)) {
      return false;
    }
    const region = this.getRegion(control.regionId);
    if (!region) return false;
    if (region.dialogId) {
      return this.openDialogStack.includes(region.dialogId);
    }
    // 模态弹窗打开期间，页面底层分区不可达
    return this.openDialogStack.length === 0;
  }

  isControlAvailableById(id: string): boolean {
    const c = this.getControl(id);
    return c ? this.isControlAvailable(c) : false;
  }

  /** 当前可聚焦控件，按文档（Tab）顺序 */
  tabbableControls(): ControlDef[] {
    return this.config.controls.filter((c) => this.isControlAvailable(c));
  }

  /** 当前可操作分区（含弹窗分区），按配置顺序去重 */
  availableRegions(): RegionView[] {
    const result: RegionView[] = [];
    for (const region of this.config.regions) {
      const inOpenDialog = region.dialogId
        ? this.openDialogStack.includes(region.dialogId)
        : this.openDialogStack.length === 0;
      if (!inOpenDialog) continue;
      const hasTabbable = this.config.controls.some(
        (c) => c.regionId === region.id && this.isControlAvailable(c),
      );
      if (hasTabbable) {
        result.push({ id: region.id, label: region.label, role: region.role });
      }
    }
    return result;
  }

  snapshot(): FocusSnapshot {
    const focused = this.focusId ? this.getControl(this.focusId) : undefined;
    const regionId = focused ? focused.regionId : null;
    const region = this.getRegion(regionId);
    return {
      focusControlId: this.focusId,
      regionId,
      regionLabel: region ? region.label : null,
      availableRegions: this.availableRegions(),
      tabbableIds: this.tabbableControls().map((c) => c.id),
    };
  }

  reset(): void {
    this.openDialogStack = [];
    this.removedIds = new Set();
    this.hiddenIds = new Set();
    this.triggerByDialog = new Map();
    this.focusId = null;
    this.frameLog = [];
    this.bump();
  }

  clearFrameLog(): void {
    this.frameLog = [];
    this.bump();
  }

  /** 程序化设置焦点（步骤开始前定位起始控件）；不可达时返回 false */
  setFocus(id: string | null): boolean {
    if (id === null) {
      this.focusId = null;
      this.bump();
      return true;
    }
    if (!this.isControlAvailableById(id)) return false;
    this.focusId = id;
    this.bump();
    return true;
  }

  // ---- 动作执行 ----
  executeAction(action: KeyAction): ActionFrame {
    const before = this.snapshot();
    let skipped: string[] = [];
    let stateChanged = false;
    let fallbackNote: string | undefined;

    switch (action) {
      case 'Tab':
      case 'Shift+Tab':
        skipped = this.moveTab(action === 'Tab' ? 1 : -1);
        break;
      case 'F6':
      case 'Shift+F6':
        this.moveRegion(action === 'F6' ? 1 : -1);
        stateChanged = true;
        break;
      case 'ArrowUp':
      case 'ArrowDown':
        this.moveInGroup(action === 'ArrowDown' ? 1 : -1);
        break;
      case 'Enter':
      case 'Space': {
        const result = this.activateFocused();
        stateChanged = result.stateChanged;
        fallbackNote = result.fallbackNote;
        break;
      }
      case 'Escape': {
        const result = this.closeTopDialog('键盘 Escape');
        stateChanged = result.closed;
        fallbackNote = result.fallbackNote;
        break;
      }
    }

    const after = this.snapshot();
    const outcome = this.classify(before, after, skipped, stateChanged);
    const frame: ActionFrame = {
      action,
      before,
      after,
      outcome,
      skippedControlIds: skipped,
      stateChanged,
      fallbackNote,
      at: Date.now(),
    };
    this.frameLog.push(frame);
    if (this.frameLog.length > 200) this.frameLog.shift();
    this.bump();
    return frame;
  }

  /**
   * Tab 移动：在当前可聚焦序列中前进/后退，不循环（边界处不动）。
   * 返回途中被跳过的隐藏/已移除控件 id。
   */
  private moveTab(direction: 1 | -1): string[] {
    const all = this.config.controls;
    const tabbable = this.tabbableControls();
    if (tabbable.length === 0) return [];

    const currentIndex = this.focusId
      ? tabbable.findIndex((c) => c.id === this.focusId)
      : -1;

    if (currentIndex === -1) {
      // 焦点在 body 等非控件上：Tab 进首个，Shift+Tab 进末个
      const target = direction === 1 ? tabbable[0] : tabbable[tabbable.length - 1];
      this.focusId = target.id;
      return [];
    }

    const targetIndex = currentIndex + direction;
    if (targetIndex < 0 || targetIndex >= tabbable.length) {
      return []; // 边界：动作无作用
    }

    // 文档顺序中位于当前与下一个可达控件之间、却不可达的控件 = 被跳过
    const currentGlobal = all.findIndex((c) => c.id === tabbable[currentIndex].id);
    const targetGlobal = all.findIndex((c) => c.id === tabbable[targetIndex].id);
    const skipped = all
      .slice(
        Math.min(currentGlobal, targetGlobal) + 1,
        Math.max(currentGlobal, targetGlobal),
      )
      .filter((c) => !this.isControlAvailable(c))
      .map((c) => c.id);

    this.focusId = tabbable[targetIndex].id;
    return skipped;
  }

  /** F6 分区跳转：跳到下一/上一可操作分区的首个控件，不循环 */
  private moveRegion(direction: 1 | -1): void {
    const regions = this.availableRegions();
    if (regions.length === 0) return;
    const focused = this.focusId ? this.getControl(this.focusId) : undefined;
    const currentRegionId = focused ? focused.regionId : null;
    const currentIndex = regions.findIndex((r) => r.id === currentRegionId);

    let targetIndex: number;
    if (currentIndex === -1) {
      targetIndex = direction === 1 ? 0 : regions.length - 1;
    } else {
      targetIndex = currentIndex + direction;
      if (targetIndex < 0 || targetIndex >= regions.length) return; // 边界不动
    }

    const first = this.tabbableControls().find((c) => c.regionId === regions[targetIndex].id);
    if (first) this.focusId = first.id;
  }

  /** 方向键：仅在同 groupId 的可达控件间移动 */
  private moveInGroup(direction: 1 | -1): void {
    const focused = this.focusId ? this.getControl(this.focusId) : undefined;
    if (!focused || !focused.groupId) return;
    const peers = this.tabbableControls().filter((g) => g.groupId === focused.groupId);
    const index = peers.findIndex((c) => c.id === focused.id);
    const target = peers[index + direction];
    if (target) this.focusId = target.id;
  }

  private activateFocused(): { stateChanged: boolean; fallbackNote?: string } {
    const focused = this.focusId ? this.getControl(this.focusId) : undefined;
    if (!focused || !focused.behavior) return { stateChanged: false };
    const b = focused.behavior;
    let stateChanged = false;
    let fallbackNote: string | undefined;

    if (b.removeControls?.length) {
      b.removeControls.forEach((id) => this.removedIds.add(id));
      stateChanged = true;
    }
    if (b.hideControls?.length) {
      b.hideControls.forEach((id) => this.hiddenIds.add(id));
      stateChanged = true;
    }
    if (b.unhideControls?.length) {
      b.unhideControls.forEach((id) => this.hiddenIds.delete(id));
      stateChanged = true;
    }

    if (b.opensDialog) {
      this.openDialogStack.push(b.opensDialog);
      this.triggerByDialog.set(b.opensDialog, focused.id);
      const first = this.tabbableControls().find(
        (c) => this.getRegion(c.regionId)?.dialogId === b.opensDialog,
      );
      this.focusId = first ? first.id : null;
      stateChanged = true;
    } else if (b.closeTopDialog) {
      const result = this.closeTopDialog(
        `控件「${focused.label}」`,
        b.closeTopDialogLoseFocus === true,
      );
      stateChanged = true;
      fallbackNote = result.fallbackNote;
    }
    return { stateChanged, fallbackNote };
  }

  /**
   * 关闭顶层弹窗并归还焦点。
   * 规则（WAI-ARIA 对话框实践）：优先归还触发控件；触发控件已消失时，
   * 取文档顺序中其后的第一个可聚焦控件，没有则取前面的最近一个。
   */
  private closeTopDialog(
    triggerSource: string,
    loseFocus = false,
  ): { closed: boolean; fallbackNote?: string } {
    const dialogId = this.openDialogStack[this.openDialogStack.length - 1];
    if (!dialogId) return { closed: false };
    this.openDialogStack.pop();
    const triggerId = this.triggerByDialog.get(dialogId);
    this.triggerByDialog.delete(dialogId);

    if (loseFocus) {
      // 缺陷演示：关闭后焦点落到 body
      this.focusId = null;
      return {
        closed: true,
        fallbackNote: `${triggerSource}关闭弹窗后未归还焦点，焦点落到 body（焦点丢失）`,
      };
    }

    if (triggerId && this.isControlAvailableById(triggerId)) {
      this.focusId = triggerId;
      return { closed: true };
    }

    // 触发控件已随 DOM 变化消失：按规则寻找替代位置
    const fallback = this.findFallbackControl(triggerId);
    this.focusId = fallback ? fallback.id : null;
    const note = fallback
      ? `触发控件 ${triggerId ?? '(未知)'} 已不存在：按规则取文档顺序中其后的第一个可聚焦控件「${fallback.label}」`
      : `触发控件 ${triggerId ?? '(未知)'} 已不存在，且页面没有任何可聚焦控件，焦点落到 body`;
    return { closed: true, fallbackNote: note };
  }

  private findFallbackControl(triggerId: string | undefined): ControlDef | undefined {
    const all = this.config.controls;
    const start = triggerId ? all.findIndex((c) => c.id === triggerId) : -1;
    const tabbable = this.tabbableControls();
    if (start === -1) return tabbable[0];
    const after = tabbable.find((c) => all.findIndex((x) => x.id === c.id) > start);
    if (after) return after;
    const before = [...tabbable]
      .reverse()
      .find((c) => all.findIndex((x) => x.id === c.id) < start);
    return before;
  }

  private classify(
    before: FocusSnapshot,
    after: FocusSnapshot,
    skipped: string[],
    stateChanged: boolean,
  ): StepOutcome {
    // 焦点丢失优先级最高：弹窗关闭落到 body 等情况需要被明确识别
    if (before.focusControlId !== null && after.focusControlId === null) {
      return 'focus-lost';
    }
    // 动作路径上跳过了被隐藏/移除的控件
    if (skipped.length > 0) return 'hidden-skipped';
    if (before.focusControlId === after.focusControlId && !stateChanged) {
      return 'no-effect';
    }
    // 焦点未变但界面状态变化（如隐藏/移除、开关弹窗后回到原控件）也算动作生效
    if (before.focusControlId === after.focusControlId) return 'ok';
    if (before.regionId !== after.regionId) return 'region-moved';
    return 'ok';
  }
}
