import type {
  AcceptanceStep,
  FocusSnapshot,
  RunRecord,
  StepOutcome,
  StepRecord,
} from './types';
import { PageRuntime } from './PageRuntime';

/** 稳定哈希：同一份步骤（顺序与内容一致）得到相同值，用于对齐两次运行 */
export function hashSteps(steps: AcceptanceStep[]): string {
  const canonical = JSON.stringify(
    steps.map((s) => [s.id, s.startControlId, s.action, s.expectedControlId, s.expectedRegionId]),
  );
  let h = 5381;
  for (let i = 0; i < canonical.length; i += 1) {
    h = (h * 33) ^ canonical.charCodeAt(i);
  }
  return `sh_${(h >>> 0).toString(16)}_${steps.length}`;
}

function describeSnapshot(s: FocusSnapshot): string {
  const region = s.regionLabel ? `分区「${s.regionLabel}」` : '无分区（body）';
  const control = s.focusControlId ?? 'body';
  return `${control} / ${region}`;
}

function buildDeviation(
  step: AcceptanceStep,
  action: StepOutcome,
  before: FocusSnapshot,
  after: FocusSnapshot,
): string {
  const expected = `预期到达控件 ${step.expectedControlId}（分区 ${step.expectedRegionId}）`;
  const actualControl = after.focusControlId ?? 'body（无焦点）';
  const actualRegion = after.regionLabel ? `分区「${after.regionLabel}」` : '无分区';
  const outcomeText: Record<StepOutcome, string> = {
    ok: '符合预期',
    'no-effect': '动作没有产生任何效果，焦点未移动',
    'region-moved': '焦点移动到了另一个分区',
    'hidden-skipped': '路径上的控件被隐藏/移除而跳过',
    'focus-lost': '焦点丢失，落到了 body',
  };
  return [
    `步骤「${step.title}」偏离：${outcomeText[action]}。`,
    `动作前：${describeSnapshot(before)}；动作后：${actualControl} / ${actualRegion}。`,
    expected,
  ].join('');
}

export interface RunOptions {
  label?: string;
  now?: () => number;
}

/**
 * 执行整套验收步骤：
 * - 每步先校验起始控件可达，再模拟动作并记录动作前后快照；
 * - 一旦出现偏离即记录首次偏离，后续步骤继续执行（完整留痕，方便复核）；
 * - 偏离后若运行时焦点与步骤起始位置不一致，以步骤声明的起始位置重新定位。
 */
export function runAcceptance(
  configId: string,
  steps: AcceptanceStep[],
  makeRuntime: () => PageRuntime,
  options: RunOptions = {},
): RunRecord {
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  const runtime = makeRuntime();
  const records: StepRecord[] = [];
  let firstDeviationIndex: number | null = null;

  steps.forEach((step, index) => {
    const before = runtime.snapshot();

    // 定位起始控件（起始控件不可达本身也是一种偏离）
    const startOk = runtime.setFocus(step.startControlId);
    const atStart = runtime.snapshot();
    const frame = runtime.executeAction(step.action);
    const after = runtime.snapshot();

    const matchesExpectation =
      startOk &&
      frame.after.focusControlId === step.expectedControlId &&
      frame.after.regionId === step.expectedRegionId;

    let deviation: string | undefined;
    if (!matchesExpectation && firstDeviationIndex === null) {
      firstDeviationIndex = index;
      if (!startOk) {
        deviation = `步骤「${step.title}」偏离：起始控件 ${step.startControlId} 当前不可达（已移除/隐藏或其弹窗未打开）。动作前：${describeSnapshot(
          before,
        )}`;
      } else {
        deviation = buildDeviation(step, frame.outcome, atStart, after);
      }
    }

    records.push({
      stepId: step.id,
      index,
      action: step.action,
      before: atStart,
      after,
      outcome: frame.outcome,
      skippedControlIds: frame.skippedControlIds,
      matchesExpectation,
      deviation,
      fallbackNote: frame.fallbackNote,
    });
  });

  const finishedAt = now();
  return {
    id: `run_${startedAt.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    configId,
    startedAt,
    finishedAt,
    stepsHash: hashSteps(steps),
    stepTitles: steps.map((s) => s.title),
    stepRecords: records,
    firstDeviationIndex,
    passed: firstDeviationIndex === null,
    label: options.label ?? (firstDeviationIndex === null ? '通过运行' : `问题运行 #${records.filter((r) => !r.matchesExpectation).length} 处偏离`),
  };
}

export interface StepDiff {
  index: number;
  title: string;
  /** 两运行在该步的结果是否一致（含偏离位置一致的情况） */
  same: boolean;
  a?: StepRecord;
  b?: StepRecord;
  detail?: string;
}

export interface RunAlignment {
  comparable: boolean;
  reason?: string;
  firstDivergenceIndex: number | null;
  diffs: StepDiff[];
}

/**
 * 对齐同一套步骤的两次运行：步骤哈希一致才可逐行比较，
 * 标出第一处分歧（动作结果、焦点或判定不同的第一步）。
 */
export function alignRuns(a: RunRecord, b: RunRecord): RunAlignment {
  if (a.stepsHash !== b.stepsHash) {
    return {
      comparable: false,
      reason: `步骤版本不一致（${a.stepsHash} vs ${b.stepsHash}），可能在两次运行之间增删过步骤，请改用同版本记录比较`,
      firstDivergenceIndex: null,
      diffs: [],
    };
  }

  const diffs: StepDiff[] = [];
  let firstDivergenceIndex: number | null = null;
  const length = Math.max(a.stepRecords.length, b.stepRecords.length);

  for (let i = 0; i < length; i += 1) {
    const ra = a.stepRecords[i];
    const rb = b.stepRecords[i];
    const same =
      !!ra &&
      !!rb &&
      ra.matchesExpectation === rb.matchesExpectation &&
      ra.outcome === rb.outcome &&
      ra.after.focusControlId === rb.after.focusControlId &&
      ra.after.regionId === rb.after.regionId;

    let detail: string | undefined;
    if (!same && ra && rb) {
      detail = `A：${ra.after.focusControlId ?? 'body'}（${ra.outcome}）；B：${
        rb.after.focusControlId ?? 'body'
      }（${rb.outcome}）`;
    } else if (!ra || !rb) {
      detail = '其中一次运行缺少该步骤的记录';
    }

    if (!same && firstDivergenceIndex === null) firstDivergenceIndex = i;
    diffs.push({
      index: i,
      title: a.stepTitles[i] ?? b.stepTitles[i] ?? `步骤 ${i + 1}`,
      same,
      a: ra,
      b: rb,
      detail,
    });
  }

  return { comparable: true, firstDivergenceIndex, diffs };
}
