import { computed, ref } from 'vue';
import {
  MAX_ABS,
  analyzeMove,
  clampPos,
  round3,
  type MoveBreakdown,
} from './counter';

/** 纸带上三个固定记号的绝对坐标(格)。 */
export const MARKS = [
  { id: 'A', coord: 25, color: '#e76f51' },
  { id: 'B', coord: 60, color: '#2a9d8f' },
  { id: 'C', coord: 95, color: '#7b5ea7' },
] as const;

export type LogKind = 'move' | 'zero' | 'info' | 'warn';

export interface LogEntry {
  id: number;
  time: string;
  kind: LogKind;
  text: string;
  detail?: string;
}

let logSeq = 0;

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function fmt(v: number): string {
  const r = round3(v);
  const s = r > 0 ? `+${r.toFixed(1)}` : r.toFixed(1);
  return s;
}

function describeMove(delta: number, bd: MoveBreakdown): { text: string; detail: string } {
  const dir = delta > 0 ? '正向拉过' : '倒拉';
  const lines: string[] = [];
  lines.push(`个位转 ${fmt(bd.turns[0])} 圈,十位转 ${fmt(bd.turns[1])} 圈,百位转 ${fmt(bd.turns[2])} 圈`);
  if (bd.ones.length > 0 && bd.ones.length <= 12) {
    lines.push(`个位跨过刻度:${bd.ones.map((v) => v.toFixed(0)).join('、')}`);
  }
  if (bd.tens.length > 0) {
    lines.push(`十位跨过刻度:${bd.tens.map((v) => v.toFixed(0)).join('、')}`);
  }
  if (bd.hundreds.length > 0) {
    lines.push(`百位跨过刻度:${bd.hundreds.map((v) => v.toFixed(0)).join('、')}`);
  }
  let chainText = '';
  if (bd.chainAt.length > 0) {
    const n = bd.maxChainPlace === 2 ? '三位连着' : '两位连着';
    const action = delta > 0 ? '进位' : '借位';
    chainText = `,在刻度 ${bd.chainAt.map((v) => v.toFixed(0)).join('、')} 发生${n}${action}`;
  }
  return {
    text: `${dir} ${Math.abs(round3(delta)).toFixed(1)} 格${chainText}`,
    detail: lines.join('\n'),
  };
}

export function useCounterStore() {
  /** 纸带在指针处的实际位置(绝对坐标,连续值)。 */
  const pos = ref(0);
  /** 清零栈:保存每次设零时指针处的实际坐标,撤销即弹出。 */
  const zeroStack = ref<number[]>([]);
  const logs = ref<LogEntry[]>([]);
  const clamped = ref(false);

  const origin = computed(() =>
    zeroStack.value.length > 0 ? zeroStack.value[zeroStack.value.length - 1] : 0,
  );
  /** 相对读数 = 实际位置 - 当前零点。 */
  const relValue = computed(() => round3(pos.value - origin.value));
  const canUndoZero = computed(() => zeroStack.value.length > 0);

  function pushLog(kind: LogKind, text: string, detail?: string) {
    logs.value.unshift({ id: ++logSeq, time: nowTime(), kind, text, detail });
    if (logs.value.length > 40) logs.value.length = 40;
  }

  function setPosSilent(v: number) {
    const target = clampPos(v);
    clamped.value = Math.abs(target - v) > 1e-4;
    pos.value = target;
  }

  function logMove(from: number, to: number, label?: string) {
    if (Math.abs(to - from) < 1e-9) return;
    const bd = analyzeMove(from, to);
    const { text, detail } = describeMove(to - from, bd);
    pushLog('move', label ? `${label} · ${text}` : text, detail);
    if (clamped.value) {
      pushLog('warn', `已到模拟器显示范围 ±${MAX_ABS} 格,超出部分被截断`);
    }
  }

  /** 应用一段位移并记录进位/借位过程。 */
  function applyDelta(delta: number, label?: string) {
    const from = pos.value;
    setPosSilent(from + delta);
    logMove(from, pos.value, label);
  }

  /** 直接落到某个实际位置(拖动过程中不写日志,松手时写)。 */
  function dragTo(v: number) {
    setPosSilent(v);
  }

  function endDrag(from: number) {
    logMove(from, pos.value, '拖动');
  }

  function zeroAt(coord: number, label: string) {
    // 零点 = 该记号在纸带上的实际坐标;纸带本身不移动,只是读数原点改到这里。
    zeroStack.value.push(coord);
    pushLog('zero', `在记号 ${label}(刻度 ${coord})处把读数设为零,实际位置不变`);
  }

  function undoZero() {
    const dropped = zeroStack.value.pop();
    if (dropped !== undefined) {
      pushLog('info', `撤销清零,零点回到刻度 ${origin.value}（相对读数随之变化,纸带未动）`);
    }
  }

  function resetAll() {
    pos.value = 0;
    zeroStack.value = [];
    clamped.value = false;
    pushLog('info', '全部重置:纸带回零、清零记录清空');
  }

  return {
    pos,
    zeroStack,
    logs,
    origin,
    relValue,
    canUndoZero,
    clamped,
    setPosSilent,
    applyDelta,
    dragTo,
    endDrag,
    zeroAt,
    undoZero,
    resetAll,
    pushLog,
  };
}

export type CounterStore = ReturnType<typeof useCounterStore>;
