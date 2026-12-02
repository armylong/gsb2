// 由两个原始输入构建一张“练习题”：校验、对齐、比较大小、必要时交换
import { Base, compareDigits, parseOperand } from './base';
import { Step, buildSteps } from './steps';

export interface Worksheet {
  base: Base;
  len: number; // 列数（对齐后）
  top: number[]; // 竖式上面一行（若负数则为交换后的较大数）
  bot: number[];
  topPad: number; // 上面一行补的前导零个数
  botPad: number;
  negative: boolean; // 被减数 < 减数
  equal: boolean; // 两数相等（含全零），结果为 0，不走借位流程
  steps: Step[];
  key: string; // 输入指纹，变了就重置进度
}

/** 输入非法或为空时返回 null（由调用方展示校验错误） */
export function buildWorksheet(base: Base, aRaw: string, bRaw: string): Worksheet | null {
  const a = parseOperand(aRaw, base);
  const b = parseOperand(bRaw, base);
  if (!a.digits.length || !b.digits.length) return null;
  if (a.invalid.length || b.invalid.length) return null;

  const len = Math.max(a.digits.length, b.digits.length);
  const pad = (ds: number[]) => [...Array<number>(len - ds.length).fill(0), ...ds];
  const ap = pad(a.digits);
  const bp = pad(b.digits);

  const cmp = compareDigits(ap, bp);
  const equal = cmp === 0;
  const negative = cmp < 0;
  const top = negative ? bp : ap;
  const bot = negative ? ap : bp;

  return {
    base,
    len,
    top,
    bot,
    topPad: len - (negative ? b.digits.length : a.digits.length),
    botPad: len - (negative ? a.digits.length : b.digits.length),
    negative,
    equal,
    steps: equal ? [] : buildSteps(base, top, bot),
    key: `${base}|${aRaw.trim()}|${bRaw.trim()}`,
  };
}
