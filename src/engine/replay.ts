import { buildCodeIndex, getLayout } from './layouts.js';
import { createInitialState, labReducer } from './reducer.js';
import type { EngineAction, LabState, PendingAccent, ReplayEvent } from './types.js';

/** 另存下来的一次试打：只保存实体键顺序，不绑定布局，所以能在两套布局里分别回放 */
export interface Recording {
  id: string;
  name: string;
  createdAt: number;
  sourceLayoutId: string;
  events: ReplayEvent[];
}

export interface ReplayStep {
  index: number;
  event: ReplayEvent;
  /** 应用这一步之前的完整状态 */
  before: LabState;
  /** 应用这一步之后的完整状态 */
  after: LabState;
  /** 对应的人类可读说明，取自状态机 notice；键在目标布局无定义时给出提示 */
  message: string;
  /** 该实体 code 在目标布局解析出的键；无定义为 null */
  resolvedKeyId: string | null;
}

export interface Replay {
  layoutId: string;
  steps: ReplayStep[];
}

function resolveAction(event: ReplayEvent, layoutId: string): EngineAction | null {
  if (event.type === 'backspace') return { type: 'backspace', event };
  const layout = getLayout(layoutId);
  const key = buildCodeIndex(layout).get(event.code);
  if (!key) return null;
  return { type: 'key', keyId: key.id, shifted: event.shifted, event };
}

/**
 * 用指定布局从空文档重放整串实体键事件。
 * 同一 code 在不同布局可能是普通字符、重音键或别的符号，
 * 这正是“同一次试打在两套布局里分别回放”的意义。
 */
export function buildReplay(events: ReplayEvent[], layoutId: string): Replay {
  let state = createInitialState(layoutId);
  const steps: ReplayStep[] = [];

  events.forEach((event, index) => {
    const before = structuredClone(state);
    const action = resolveAction(event, layoutId);
    let resolvedKeyId: string | null = null;
    if (action) {
      if (action.type === 'key') resolvedKeyId = action.keyId;
      state = labReducer(state, action);
    }
    const after = structuredClone(state);
    steps.push({
      index,
      event,
      before,
      after,
      resolvedKeyId,
      message: action
        ? (state.notice?.message ?? '')
        : `实体键 ${event.type === 'key' ? event.code : 'Backspace'} 在当前布局无对应定义，已忽略`,
    });
  });

  return { layoutId, steps };
}

/** 用目标布局的键面文字描述一个事件 */
export function describeEvent(event: ReplayEvent, layoutId: string): string {
  if (event.type === 'backspace') return '退格';
  const layout = getLayout(layoutId);
  const key = buildCodeIndex(layout).get(event.code);
  if (!key) return `[${event.code}] 无定义`;
  const out = event.shifted ? key.shift : key.base;
  let face: string;
  if (out.kind === 'dead') face = layout.accents[out.value as 'acute' | 'tilde'].symbol;
  else if (out.kind === 'space') face = '空格';
  else face = out.value;
  return `${event.shifted ? 'Shift+' : ''}${face}`;
}

export function describePending(pending: PendingAccent | null, layoutId: string): string {
  if (!pending) return '无';
  const layout = getLayout(layoutId);
  const key = layout.rows.flatMap((r) => r.keys).find((k) => k.id === pending.keyId);
  return `${pending.symbol}（${layout.accents[pending.accent].name}，来自 ${key?.label ?? pending.keyId}${pending.shifted ? ' 换挡' : ''}）`;
}
