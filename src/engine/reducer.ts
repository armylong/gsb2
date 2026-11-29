import { getLayout } from './layouts.js';
import type {
  AccentId,
  EngineAction,
  EngineNotice,
  HistoryFrame,
  KeyDef,
  LabState,
  PendingAccent,
  ReplayEvent,
} from './types.js';
import { deleteBackward, insertAtSelection } from './text.js';

export const INITIAL_LAYOUT_ID = 'latin';
const HISTORY_LIMIT = 200;

export function createInitialState(layoutId = INITIAL_LAYOUT_ID): LabState {
  return {
    layoutId,
    doc: { text: '', anchor: 0, focus: 0 },
    pending: null,
    past: [],
    future: [],
    logSeq: 0,
    notice: null,
  };
}

function findKey(state: LabState, keyId: string): KeyDef | undefined {
  const layout = getLayout(state.layoutId);
  for (const row of layout.rows) {
    const hit = row.keys.find((k) => k.id === keyId);
    if (hit) return hit;
  }
  return undefined;
}

/** 存档当前帧（文字 + 选区 + 等待中的重音），新动作会清空 redo 栈 */
function pushHistory(state: LabState): void {
  const frame: HistoryFrame = {
    doc: { ...state.doc },
    pending: state.pending ? { ...state.pending } : null,
  };
  state.past.push(frame);
  if (state.past.length > HISTORY_LIMIT) state.past.shift();
  state.future = [];
}

function bump(state: LabState, notice: EngineNotice): void {
  state.logSeq += 1;
  state.notice = notice;
}

function makePending(
  layoutId: string,
  accent: AccentId,
  keyId: string,
  shifted: boolean,
): PendingAccent {
  const layout = getLayout(layoutId);
  return {
    accent,
    keyId,
    shifted,
    symbol: layout.accents[accent].symbol,
  };
}

function shiftedLetter(value: string, shifted: boolean): string {
  return shifted && Array.from(value).length === 1 ? value.toUpperCase() : value;
}

function spacedSymbols(s: string): string {
  return Array.from(s).join(' ');
}

/** 处理一次实体/虚拟按键（不含 Shift 键本身） */
function handleKey(state: LabState, keyId: string, shifted: boolean, event?: ReplayEvent): void {
  const layout = getLayout(state.layoutId);
  const key = findKey(state, keyId);
  if (!key) return;
  const output = shifted ? key.shift : key.base;

  // 空格：有等待重音时与空格组成单独符号；否则就是普通空格
  if (output.kind === 'space') {
    if (state.pending) {
      const pending = state.pending;
      const table = layout.compose[pending.accent];
      pushHistory(state);
      state.doc = insertAtSelection(state.doc, table.standalone);
      state.pending = null;
      bump(state, {
        type: 'standalone',
        message: `${pending.symbol} + 空格 → 单独符号「${table.standalone}」`,
        replayable: true,
        emitted: table.standalone,
        event: event ?? null,
      });
      return;
    }
    pushHistory(state);
    state.doc = insertAtSelection(state.doc, ' ');
    bump(state, { type: 'char', message: '输入空格', replayable: true, event: event ?? null });
    return;
  }

  // 重音键：进入等待。已有等待中的重音时，旧的先按原符号落地，顺序可在记录里核对
  if (output.kind === 'dead') {
    pushHistory(state);
    if (state.pending) {
      const old = state.pending;
      state.doc = insertAtSelection(state.doc, old.symbol);
      state.pending = makePending(state.layoutId, output.value as AccentId, keyId, shifted);
      bump(state, {
        type: 'dead-wait',
        message: `旧重音「${old.symbol}」先落地，新重音「${state.pending.symbol}」等待下一个键`,
        replayable: true,
        emitted: old.symbol,
        event: event ?? null,
      });
    } else {
      state.pending = makePending(state.layoutId, output.value as AccentId, keyId, shifted);
      bump(state, {
        type: 'dead-wait',
        message: `重音「${state.pending.symbol}」已就绪，等待下一个字母（空格出单独符号，退格可取消）`,
        replayable: true,
        event: event ?? null,
      });
    }
    return;
  }

  // 普通字符
  const ch = output.value;
  if (state.pending) {
    const pending = state.pending;
    const table = layout.compose[pending.accent];
    const lower = ch.toLowerCase();
    const composed = table.letters[lower];
    pushHistory(state);
    if (composed !== undefined) {
      const out = shiftedLetter(composed, shifted);
      state.doc = insertAtSelection(state.doc, out);
      state.pending = null;
      bump(state, {
        type: 'compose',
        message: `${pending.symbol} + ${ch} → 组合成「${out}」`,
        replayable: true,
        emitted: out,
        event: event ?? null,
      });
    } else {
      // 没有对应组合：两个原符号按“先重音、后字母”的顺序输出
      const emitted = pending.symbol + ch;
      state.doc = insertAtSelection(state.doc, emitted);
      state.pending = null;
      bump(state, {
        type: 'no-combo',
        message: `${pending.symbol} + ${ch} 没有对应组合，按原顺序输出两个符号「${spacedSymbols(emitted)}」`,
        replayable: true,
        emitted,
        event: event ?? null,
      });
    }
    return;
  }

  pushHistory(state);
  state.doc = insertAtSelection(state.doc, ch);
  bump(state, {
    type: 'char',
    message: `输入「${ch}」`,
    replayable: true,
    event: event ?? null,
  });
}

function handleBackspace(state: LabState, event?: ReplayEvent): void {
  // 组合没打完：退格只取消等待中的重音，不动正文
  if (state.pending) {
    const pending = state.pending;
    pushHistory(state);
    state.pending = null;
    bump(state, {
      type: 'backspace-cancel',
      message: `退格取消等待中的重音「${pending.symbol}」，正文未改动`,
      replayable: true,
      event: event ?? null,
    });
    return;
  }
  pushHistory(state);
  state.doc = deleteBackward(state.doc);
  bump(state, {
    type: 'backspace',
    message: '退格删除',
    replayable: true,
    event: event ?? null,
  });
}

/** 仅同步光标/选区（用户用鼠标或方向键移动），不入历史、不产生日志 */
function handleSelection(state: LabState, anchor: number, focus: number): void {
  state.doc.anchor = anchor;
  state.doc.focus = focus;
}

function handleUndo(state: LabState): void {
  const prev = state.past.pop();
  if (!prev) return;
  state.future.push({
    doc: { ...state.doc },
    pending: state.pending ? { ...state.pending } : null,
  });
  state.doc = { ...prev.doc };
  state.pending = prev.pending ? { ...prev.pending } : null;
  bump(state, {
    type: 'undo',
    message: '撤销：被替换的文字、选区和等待中的重音一起带回',
    replayable: false,
  });
}

function handleRedo(state: LabState): void {
  const next = state.future.pop();
  if (!next) return;
  state.past.push({
    doc: { ...state.doc },
    pending: state.pending ? { ...state.pending } : null,
  });
  state.doc = { ...next.doc };
  state.pending = next.pending ? { ...next.pending } : null;
  bump(state, { type: 'redo', message: '重做', replayable: false });
}

/**
 * 外部编辑（中文 IME 上屏、外部粘贴、系统级替换）。
 * 这些输入不触发虚拟重音规则：清掉等待中的重音，避免被下一个键误用；
 * 同时把它作为一个普通历史帧入栈，之后仍可撤销回到外部输入之前。
 */
function handleExternal(
  state: LabState,
  text: string,
  anchor: number,
  focus: number,
  message: string,
): void {
  pushHistory(state);
  state.pending = null;
  state.doc = { text, anchor, focus };
  bump(state, { type: 'external', message, replayable: false });
}

function handleSwitchLayout(
  state: LabState,
  layoutId: string,
  flush: 'standalone' | 'discard' | null,
): void {
  if (layoutId === state.layoutId) return;
  const pending = state.pending;
  if (pending && flush === null) {
    throw new Error('switch-layout 需要先决定未落地重音的去留');
  }
  if (pending && flush === 'standalone') {
    const layout = getLayout(state.layoutId);
    const symbol = layout.compose[pending.accent].standalone;
    pushHistory(state);
    state.doc = insertAtSelection(state.doc, symbol);
    state.pending = null;
    state.layoutId = layoutId;
    bump(state, {
      type: 'layout-switch',
      message: `切换布局：等待中的「${pending.symbol}」先作为单独符号「${symbol}」落地，不带入新布局`,
      replayable: false,
      emitted: symbol,
    });
    return;
  }
  if (pending && flush === 'discard') {
    pushHistory(state);
    state.pending = null;
    state.layoutId = layoutId;
    bump(state, {
      type: 'layout-switch',
      message: `切换布局：等待中的「${pending.symbol}」已丢弃，不带入新布局`,
      replayable: false,
    });
    return;
  }
  state.layoutId = layoutId;
  bump(state, { type: 'layout-switch', message: '切换键盘布局', replayable: false });
}

export function labReducer(prev: LabState, action: EngineAction): LabState {
  const state: LabState = structuredClone(prev);

  switch (action.type) {
    case 'key':
      handleKey(state, action.keyId, action.shifted, action.event);
      break;
    case 'backspace':
      handleBackspace(state, action.event);
      break;
    case 'selection':
      handleSelection(state, action.anchor, action.focus);
      break;
    case 'undo':
      handleUndo(state);
      break;
    case 'redo':
      handleRedo(state);
      break;
    case 'external':
      handleExternal(state, action.text, action.anchor, action.focus, action.message);
      break;
    case 'switch-layout':
      handleSwitchLayout(state, action.layoutId, action.flush);
      break;
    case 'reset':
      return createInitialState(prev.layoutId);
    default:
      return prev;
  }
  return state;
}
