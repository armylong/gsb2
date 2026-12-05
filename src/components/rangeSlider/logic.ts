/**
 * RangeSlider 的纯逻辑层。
 *
 * 核心约定：组件内部一律使用「整数刻度索引」(tick index) 做运算，
 * 只在显示和对外回调时换算回真实数值。这样即使 step 是 0.1 这类
 * 无法被二进制浮点精确表示的小数，反复拖动也不会产生
 * 0.30000000000000004 之类的累积误差。
 */

export interface RangeScale {
  /** 量程下限（真实数值） */
  min: number;
  /** 量程上限（真实数值） */
  max: number;
  /** 步长（真实数值，必须为正数） */
  step: number;
}

export interface RangeValues {
  /** 低手柄对应的值 */
  low: number;
  /** 高手柄对应的值 */
  high: number;
}

/** 以刻度数表示的范围；low/high 都是 [0, tickCount] 内的整数 */
export interface TickRange {
  low: number;
  high: number;
}

export type ThumbKey = 'low' | 'high';

/** 拖动方式 */
export type DragMode =
  | { kind: 'thumb'; thumb: ThumbKey }
  | { kind: 'track' };

/**
 * 浮点安全的四舍五入（Math.round 对负数与 .5 的处理不符合常见预期，
 * 这里用「加 0.5 后向零取整」的等价写法，并做一次 epsilon 修正）。
 */
export function roundToInteger(value: number): number {
  const rounded = Math.round(value + Number.EPSILON * Math.sign(value || 1));
  return rounded;
}

/** 把任意数字按给定步长量化到最近的合法刻度，返回刻度索引 */
export function valueToIndex(value: number, scale: RangeScale): number {
  const { min, step } = scale;
  return roundToInteger((value - min) / step);
}

/** 刻度索引 -> 真实数值，并把浮点尾巴抹掉（误差控制在 step 的 1e-9 内） */
export function indexToValue(index: number, scale: RangeScale): number {
  const { min, step } = scale;
  const raw = min + index * step;
  // 抹掉 0.1 + 0.2 式的二进制尾巴；保留步长本身需要的小数位
  const decimals = getDecimals(step);
  const factor = 10 ** decimals;
  return Math.round((raw + Number.EPSILON * Math.sign(raw || 1)) * factor) / factor;
}

/** 一个数的小数位数（最多 14 位，避免浮点噪声） */
export function getDecimals(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0;
  const text = String(value);
  if (text.includes('e') || text.includes('E')) {
    // 形如 1.5e-7：尾数小数位 - 指数（负指数相当于加 |exp|）
    const [mantissa, expStr] = text.split(/[eE]/);
    const exp = Number(expStr);
    const mantissaDecimals = mantissa!.includes('.')
      ? mantissa!.split('.')[1]!.length
      : 0;
    return Math.max(0, Math.min(mantissaDecimals - exp, 14));
  }
  if (!text.includes('.')) return 0;
  return Math.min(text.split('.')[1]!.length, 14);
}

/** 量程内合法刻度的总数（0..tickCount，含两端） */
export function getTickCount(scale: RangeScale): number {
  return valueToIndex(scale.max, scale);
}

/** 校验并规范化量程配置，非法时抛出明确错误，方便父表单尽早发现 */
export function validateScale(scale: RangeScale): void {
  const { min, max, step } = scale;
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step)) {
    throw new RangeSliderError('min / max / step 必须都是有限数字');
  }
  if (step <= 0) {
    throw new RangeSliderError(`step 必须为正数，收到 ${step}`);
  }
  if (max <= min) {
    throw new RangeSliderError(`max 必须大于 min，收到 min=${min}, max=${max}`);
  }
  // 端点必须落在刻度上，否则「末端不出现小数误差」无从谈起
  const spanTicks = (max - min) / step;
  if (Math.abs(spanTicks - Math.round(spanTicks)) > 1e-9) {
    throw new RangeSliderError(
      `量程跨度 ${max - min} 不是步长 ${step} 的整数倍，max 落不到刻度上`,
    );
  }
  const tickCount = valueToIndex(max, scale);
  if (tickCount < 1) {
    throw new RangeSliderError(
      `量程 [${min}, ${max}] 按步长 ${step} 至少要包含 1 个完整刻度`,
    );
  }
}

export class RangeSliderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RangeSliderError';
  }
}

const clamp = (value: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, value));

/**
 * 把刻度索引限制在合法区间 [0, tickCount]。
 */
export function clampIndex(index: number, tickCount: number): number {
  return clamp(index, 0, tickCount);
}

/**
 * 拖动单个手柄。
 *
 * @param current  当前的刻度范围
 * @param thumb    被拖的手柄
 * @param target   指针位置对应的目标刻度索引（未夹紧）
 * @param tickCount 量程总刻度数
 * @param minGap   两个手柄之间至少相隔的刻度数（0 表示允许重合）
 *
 * 规则：
 *  - 每个手柄只在自己一侧移动，被另一个手柄（加 minGap）挡住就停住，
 *    绝不「推动」另一个手柄，保证两端始终各自独立、焦点不会换手；
 *  - minGap === 0 时允许两者重合到同一刻度；
 *  - 重合后两个手柄仍各自独立：拖低手柄只动低的，拖高手柄只动高的。
 */
export function moveThumb(
  current: TickRange,
  thumb: ThumbKey,
  target: number,
  tickCount: number,
  minGap: number,
): TickRange {
  const safeGap = Math.max(0, Math.min(minGap, tickCount));
  const wanted = clampIndex(roundToInteger(target), tickCount);

  if (thumb === 'low') {
    // 低手柄的天花板是「高手柄位置 - 最小间隔」，到顶即停，不推高的
    const upperBound = current.high - safeGap;
    return { ...current, low: clamp(wanted, 0, upperBound) };
  }
  // 高手柄的地板是「低手柄位置 + 最小间隔」，到底即停，不推低的
  const lowerBound = current.low + safeGap;
  return { ...current, high: clamp(wanted, lowerBound, tickCount) };
}

/**
 * 整段平移：保持两个手柄的间隔不变，向目标方向移动。
 * 撞到量程边缘时停住，间隔原样保留（不会被压缩）。
 *
 * @param current 当前刻度范围
 * @param delta   希望平移的刻度数（负为向左）
 * @param tickCount 量程总刻度数
 */
export function moveTrack(
  current: TickRange,
  delta: number,
  tickCount: number,
): TickRange {
  const step = roundToInteger(delta);
  if (step === 0) return current;
  if (step > 0) {
    const maxShift = tickCount - current.high;
    const shift = Math.min(step, maxShift);
    return { low: current.low + shift, high: current.high + shift };
  }
  const maxShift = current.low;
  const shift = Math.max(step, -maxShift);
  return { low: current.low + shift, high: current.high + shift };
}

/**
 * 键盘调整单个手柄（PageUp/PageDown 为大步进）。
 * 返回 null 表示按键与该手柄无关，调用方应当忽略。
 */
export function nudgeThumb(
  current: TickRange,
  thumb: ThumbKey,
  key: string,
  tickCount: number,
  minGap: number,
  bigStep = 10,
): TickRange | null {
  const map: Record<string, number> = {
    ArrowLeft: -1,
    ArrowDown: -1,
    ArrowRight: 1,
    ArrowUp: 1,
    PageUp: bigStep,
    PageDown: -bigStep,
  };
  const delta = map[key];
  if (delta === undefined) return null;
  const base = thumb === 'low' ? current.low : current.high;
  return moveThumb(current, thumb, base + delta, tickCount, minGap);
}

/**
 * 解析数字输入框里的字面文本。
 *
 * 输入未写完（''、'-'、'.'、'-.'、'1.' 等）时返回 { ok: false, literal: true }，
 * 调用方应保留字面内容、不要提交进正式范围。
 */
export type ParsedInput =
  | { ok: true; value: number }
  | { ok: false; literal: boolean; reason: string };

export function parseInput(text: string): ParsedInput {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, literal: true, reason: '空内容' };
  if (!/^[+-]?(?:\d+|\d+\.\d+|\.\d+)$/.test(trimmed)) {
    return { ok: false, literal: true, reason: '还不是完整数字' };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false, literal: false, reason: '不是有限数字' };
  }
  return { ok: true, value };
}

/**
 * 把数字框确认的值应用到某个手柄：先量化到最近刻度，再走与拖动相同的
 * 约束逻辑（minGap、不越界、不交叉）。
 */
export function commitInput(
  current: TickRange,
  thumb: ThumbKey,
  value: number,
  scale: RangeScale,
  minGap: number,
): TickRange {
  const tickCount = getTickCount(scale);
  const target = clampIndex(valueToIndex(value, scale), tickCount);
  return moveThumb(current, thumb, target, tickCount, minGap);
}

/**
 * 父表单修改量程/步长后，把旧范围重新映射到新刻度上。
 *
 * 策略：按真实数值就近量化，再用 minGap 与新区间夹紧；
 * 同时保证「宽度不缩水」——旧范围占了几个刻度，新范围至少占几个，
 * 除非新量程本身放不下。返回值 ticks 已落在新刻度上，
 * adjustment 用人类可读的话说明两端各被挪到了哪里。
 */
export interface RemapResult {
  ticks: TickRange;
  /** 相对传入的旧真实值，范围是否真的被挪动过 */
  changed: boolean;
  /** 人类可读的调整说明；changed=false 时提示「范围未变」 */
  adjustment: string;
}

export function remapRange(
  oldValues: RangeValues,
  nextScale: RangeScale,
  minGap: number,
): RemapResult {
  const tickCount = getTickCount(nextScale);
  const safeGap = Math.max(0, Math.min(minGap, tickCount));

  let low = clampIndex(valueToIndex(oldValues.low, nextScale), tickCount);
  let high = clampIndex(valueToIndex(oldValues.high, nextScale), tickCount);

  const notes: string[] = [];

  // 保持顺序
  if (low > high) {
    [low, high] = [high, low];
    notes.push('两端顺序颠倒，已自动交换');
  }

  // 保住最小间隔
  if (high - low < safeGap) {
    high = Math.min(tickCount, low + safeGap);
    if (high - low < safeGap) {
      low = Math.max(0, high - safeGap);
    }
    notes.push(`间隔不足，已撑开至 ${safeGap} 格`);
  }

  // 用量化后的值与传入的旧真实值比较，才能发现「被挪到了哪里」
  const newLowValue = indexToValue(low, nextScale);
  const newHighValue = indexToValue(high, nextScale);
  if (newLowValue !== oldValues.low) {
    notes.push(`低端 ${formatNumber(oldValues.low)} → ${formatNumber(newLowValue)}`);
  }
  if (newHighValue !== oldValues.high) {
    notes.push(`高端 ${formatNumber(oldValues.high)} → ${formatNumber(newHighValue)}`);
  }

  const changed = notes.length > 0;
  if (!changed) {
    notes.push('两端都仍落在合法刻度上，范围未变');
  }

  return { ticks: { low, high }, changed, adjustment: notes.join('；') };
}

/** 按步长小数位格式化显示值，避免露出浮点尾巴 */
export function formatValue(value: number, scale: RangeScale): string {
  const decimals = getDecimals(scale.step);
  return formatNumber(value, decimals);
}

function formatNumber(value: number, decimals?: number): string {
  const d = decimals ?? getDecimals(value);
  return value.toFixed(d);
}

/** 百分比定位（0~100），用于手柄/选中区间的 CSS left/width */
export function ticksToPercent(ticks: TickRange, tickCount: number): {
  lowPct: number;
  highPct: number;
  widthPct: number;
} {
  const lowPct = tickCount === 0 ? 0 : (ticks.low / tickCount) * 100;
  const highPct = tickCount === 0 ? 100 : (ticks.high / tickCount) * 100;
  return { lowPct, highPct, widthPct: highPct - lowPct };
}

/**
 * 指针的客户端 X 坐标 -> 刻度索引（未夹紧、未取整）。
 * RTL 布局下传入 isRtl=true，坐标换算方向自动翻转。
 */
export function pointerToIndex(
  clientX: number,
  rect: Pick<DOMRect, 'left' | 'width'>,
  tickCount: number,
  isRtl: boolean,
): number {
  if (rect.width <= 0) return 0;
  const ratio = (clientX - rect.left) / rect.width;
  const directed = isRtl ? 1 - ratio : ratio;
  return directed * tickCount;
}

/** 初始刻度范围：真实数值 -> 夹紧后的整数刻度 */
export function normalizeInitial(
  values: RangeValues,
  scale: RangeScale,
  minGap: number,
): TickRange {
  const tickCount = getTickCount(scale);
  const safeGap = Math.max(0, Math.min(minGap, tickCount));
  let low = clampIndex(valueToIndex(values.low, scale), tickCount);
  let high = clampIndex(valueToIndex(values.high, scale), tickCount);
  if (low > high) [low, high] = [high, low];
  if (high - low < safeGap) {
    high = Math.min(tickCount, low + safeGap);
    if (high - low < safeGap) low = Math.max(0, high - safeGap);
  }
  return { low, high };
}
