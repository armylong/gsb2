import { Rule } from './rule';

/**
 * 两套内置样例，盒子与步骤完全相同，唯一差别是第 2 步是否放回。
 * 样例二因为第 2 步不放回，"第1步蓝 → 第2步绿"这条路会把盒 B 抽空，
 * 第 3 步走到空盒。
 */

const baseBoxes: Rule['boxes'] = {
  A: { red: 1, blue: 1, green: 0 },
  B: { red: 0, blue: 0, green: 1 },
};

export const PRESET_REPLACE: Rule = {
  boxes: baseBoxes,
  steps: [
    { box: 'A', follow: { red: 'A', blue: 'A', green: 'A' }, replace: false },
    { box: 'byPrev', follow: { red: 'A', blue: 'B', green: 'A' }, replace: true },
    { box: 'B', follow: { red: 'B', blue: 'B', green: 'B' }, replace: false },
  ],
};

export const PRESET_NO_REPLACE: Rule = {
  boxes: baseBoxes,
  steps: [
    { box: 'A', follow: { red: 'A', blue: 'A', green: 'A' }, replace: false },
    { box: 'byPrev', follow: { red: 'A', blue: 'B', green: 'A' }, replace: false },
    { box: 'B', follow: { red: 'B', blue: 'B', green: 'B' }, replace: false },
  ],
};

export function cloneRule(rule: Rule): Rule {
  return JSON.parse(JSON.stringify(rule)) as Rule;
}
