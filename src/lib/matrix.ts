import { useSyncExternalStore } from 'react';
import { MATRIX_ORDER, type ExampleId, type PaneSide } from './timing';

/**
 * 就绪矩阵：七个通道（6 个对照栏 + 1 个设置探针）的实时状态。
 * `ready=false` 表示该通道还有过渡在飞（操作仍可接收，按最后一次落状态）；
 * `ready=true` 表示已结算到目标落点 —— 即「现在可以继续操作」。
 */

export interface MatrixCell {
  id: string;
  label: string;
  example: ExampleId | 'probe';
  side: PaneSide | 'global';
  ready: boolean;
  /** 最近一次落点 / 当前目标的人读描述。 */
  target: string;
}

type CellInput = Omit<MatrixCell, 'label' | 'example' | 'side'> &
  Partial<Pick<MatrixCell, 'label' | 'example' | 'side'>>;

const DEFAULT_LABEL: Record<string, { label: string; example: MatrixCell['example']; side: MatrixCell['side'] }> = {
  'views:full': { label: '视图 · 普通', example: 'views', side: 'full' },
  'views:reduced': { label: '视图 · 减少', example: 'views', side: 'reduced' },
  'expand:full': { label: '展开 · 普通', example: 'expand', side: 'full' },
  'expand:reduced': { label: '展开 · 减少', example: 'expand', side: 'reduced' },
  'toast:full': { label: '提示 · 普通', example: 'toast', side: 'full' },
  'toast:reduced': { label: '提示 · 减少', example: 'toast', side: 'reduced' },
  probe: { label: '设置探针', example: 'probe', side: 'global' },
};

class MatrixStore {
  private cells = new Map<string, MatrixCell>();
  private snapshot: MatrixCell[] = [];
  private listeners = new Set<() => void>();

  set(input: CellInput): void {
    const meta = DEFAULT_LABEL[input.id];
    const cell: MatrixCell = {
      id: input.id,
      ready: input.ready,
      target: input.target,
      label: input.label ?? meta?.label ?? input.id,
      example: input.example ?? meta?.example ?? 'probe',
      side: input.side ?? meta?.side ?? 'global',
    };
    this.cells.set(cell.id, cell);
    this.snapshot = MATRIX_ORDER.map((id) => this.cells.get(id)).filter(
      (c): c is MatrixCell => Boolean(c),
    );
    this.listeners.forEach((fn) => fn());
  }

  reset(id: string, target: string): void {
    const existing = this.cells.get(id);
    this.set({
      id,
      ready: true,
      target,
      label: existing?.label,
      example: existing?.example,
      side: existing?.side,
    });
  }

  getCells(): MatrixCell[] {
    return this.snapshot;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): MatrixCell[] => this.snapshot;
}

export const matrix = new MatrixStore();

export function useMatrixCells(): MatrixCell[] {
  return useSyncExternalStore(matrix.subscribe, matrix.getSnapshot);
}

/** 各通道初始矩阵文案。 */
export const INITIAL_CELL_TARGET: Record<string, string> = {
  'views:full': '概览视图 · 已就绪',
  'views:reduced': '概览视图 · 已就绪',
  'expand:full': '4 条全部收起 · 已就绪',
  'expand:reduced': '4 条全部收起 · 已就绪',
  'toast:full': '提示区为空 · 已就绪',
  'toast:reduced': '提示区为空 · 已就绪',
  probe: '探针在起点 · 已就绪',
};

export function seedMatrix(): void {
  for (const id of MATRIX_ORDER) {
    matrix.set({ id, ready: true, target: INITIAL_CELL_TARGET[id] });
  }
}
