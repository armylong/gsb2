import {
  BoxState,
  COLOR_LABEL,
  COLORS,
  Color,
  Rule,
  boxTotal,
  cloneBoxes,
} from './rule';

export type StepOutcome = Color | 'empty';

export interface Trial {
  /** 每一步的结果；遇到空盒后路径终止，后面的步没有结果 */
  outcomes: StepOutcome[];
  /** 是否以空盒结束 */
  endedEmpty: boolean;
}

/** 按规则随机走一遍（实验用） */
export function simulateTrial(rule: Rule, rand: () => number = Math.random): Trial {
  const states = cloneBoxes(rule.boxes);
  const outcomes: StepOutcome[] = [];
  let prevColor: Color | null = null;
  let endedEmpty = false;

  for (let i = 0; i < rule.steps.length; i++) {
    const step = rule.steps[i];
    const box = step.box === 'byPrev' ? step.follow[prevColor as Color] : step.box;
    const before: BoxState = states[box];
    const total = boxTotal(before);
    if (total === 0) {
      outcomes.push('empty');
      endedEmpty = true;
      break;
    }
    let r = rand() * total;
    let drawn: Color = COLORS[COLORS.length - 1];
    for (const c of COLORS) {
      if (before[c] > 0) {
        if (r < before[c]) {
          drawn = c;
          break;
        }
        r -= before[c];
      }
    }
    outcomes.push(drawn);
    if (!step.replace) states[box][drawn] -= 1;
    prevColor = drawn;
  }
  return { outcomes, endedEmpty };
}

export function outcomeLabel(o: StepOutcome): string {
  return o === 'empty' ? '空盒' : COLOR_LABEL[o];
}

export function trialKey(t: Trial): string {
  return t.outcomes.map(outcomeLabel).join('→');
}

/** 按已发生的结果重放，算出两个盒子现在的状态（手动逐次抽取用） */
export function replayStates(
  rule: Rule,
  outcomes: StepOutcome[],
): Record<'A' | 'B', BoxState> {
  const states = cloneBoxes(rule.boxes);
  let prevColor: Color | null = null;
  for (let i = 0; i < outcomes.length; i++) {
    const o = outcomes[i];
    if (o === 'empty') break;
    const step = rule.steps[i];
    const box = step.box === 'byPrev' ? step.follow[prevColor as Color] : step.box;
    if (!step.replace) states[box][o] -= 1;
    prevColor = o;
  }
  return states;
}

/** 第 stepIdx 步（0 起）按规则该用哪个盒子 */
export function boxForStep(
  rule: Rule,
  stepIdx: number,
  outcomes: StepOutcome[],
): 'A' | 'B' {
  const step = rule.steps[stepIdx];
  const prevColor = stepIdx === 0 ? null : (outcomes[stepIdx - 1] as Color);
  return step.box === 'byPrev' ? step.follow[prevColor as Color] : step.box;
}
