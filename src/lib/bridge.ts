import { ledger } from './ledger';
import { matrix } from './matrix';
import type { StageAction, StageHandle } from './actions';
import type { ExampleId, OverrideMode } from './timing';

/**
 * 页面级桥接注册表：让同步工具条、分步脚本、Playwright 冒烟（window.__motionLab）
 * 都能以同一条动作协议驱动六个独立栏位与设置探针。
 * 每个栏位组件挂载时注册一个 StageHandle，卸载时注销。
 */

export interface MotionApi {
  setOverride: (mode: OverrideMode) => void;
}

class LabBridge {
  readonly ledger = ledger;
  readonly matrix = matrix;

  private handles = new Map<string, StageHandle>();
  motion: MotionApi | null = null;

  register(handle: StageHandle): () => void {
    this.handles.set(handle.id, handle);
    return () => {
      if (this.handles.get(handle.id) === handle) this.handles.delete(handle.id);
    };
  }

  get(id: string): StageHandle | undefined {
    return this.handles.get(id);
  }

  dispatch(id: string, action: StageAction): void {
    this.handles.get(id)?.dispatch(action);
  }

  /** 同一动作同时发给某个例子的普通 / 减少两栏。 */
  dispatchPair(example: ExampleId, action: StageAction): void {
    this.dispatch(`${example}:full`, action);
    this.dispatch(`${example}:reduced`, action);
  }

  setPairProfile(example: ExampleId, profile: 'full' | 'reduced'): void {
    this.handles.get(`${example}:full`)?.setProfile?.(profile);
    this.handles.get(`${example}:reduced`)?.setProfile?.(profile);
  }

  resetExample(example: ExampleId): void {
    this.handles.get(`${example}:full`)?.reset();
    this.handles.get(`${example}:reduced`)?.reset();
    ledger.log({
      example,
      side: 'global',
      kind: 'reset',
      text: `「${exampleTitle(example)}」两栏已恢复初始状态：逻辑状态、过渡代际与临时提示队列全部重置，未触发的完成通知已取消。`,
    });
  }

  resetAll(): void {
    for (const handle of this.handles.values()) handle.reset();
    ledger.log({
      example: 'global',
      side: 'global',
      kind: 'reset',
      text: '全部示例与设置探针已恢复初始状态；临时提示「正在展示 + 排队未显示」的消息与计时器一并清空。',
    });
    // 通知页面上的其他 UI（如脚本控制台进度）同步复位。
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('motion-lab:reset-all'));
    }
  }

  setOverride(mode: OverrideMode): void {
    this.motion?.setOverride(mode);
  }
}

function exampleTitle(id: ExampleId): string {
  return id === 'views' ? '视图切换' : id === 'expand' ? '展开内容' : '临时提示';
}

export const lab = new LabBridge();

declare global {
  interface Window {
    __motionLab?: LabBridge;
  }
}

if (typeof window !== 'undefined') {
  window.__motionLab = lab;
}
