import type { EquationState, EquationTerm } from './types'

export interface ExercisePreset {
  id: string
  title: string
  description: string
  maxCoefficient: number
  left: Array<{ formula: string; lockedCoefficient: number | null }>
  right: Array<{ formula: string; lockedCoefficient: number | null }>
}

let termSeq = 0
function makeTerm(formula: string, lockedCoefficient: number | null): EquationTerm {
  termSeq += 1
  return {
    id: `t${termSeq}_${formula.replace(/[^A-Za-z0-9]/g, '')}`,
    formula,
    coefficient: lockedCoefficient,
    locked: lockedCoefficient !== null,
  }
}

/**
 * 入门常见反应。最后两题是多解题：
 * - 多解甲：含两个独立反应路径，系数 2,1,1,1,1,1 与 2,2,2,1,0... 类的非比例解
 * - 多解乙：铁与氧同时生成两种氧化物，存在两组互不成倍数的整数解
 */
export const EXERCISES: ExercisePreset[] = [
  {
    id: 'water-synthesis',
    title: '氢气燃烧',
    description: '最基础的配平：先盯住只在一种物质里出现的元素。',
    maxCoefficient: 10,
    left: [
      { formula: 'H2', lockedCoefficient: null },
      { formula: 'O2', lockedCoefficient: null },
    ],
    right: [{ formula: 'H2O', lockedCoefficient: null }],
  },
  {
    id: 'carbon-burn',
    title: '碳完全燃烧',
    description: '注意 O2 一个分子里有两个氧原子。',
    maxCoefficient: 10,
    left: [
      { formula: 'C', lockedCoefficient: null },
      { formula: 'O2', lockedCoefficient: null },
    ],
    right: [{ formula: 'CO2', lockedCoefficient: null }],
  },
  {
    id: 'phosphorus-burn',
    title: '红磷燃烧',
    description: 'P 以 P4 分子参加反应，下标不能改动。',
    maxCoefficient: 10,
    left: [
      { formula: 'P4', lockedCoefficient: null },
      { formula: 'O2', lockedCoefficient: null },
    ],
    right: [{ formula: 'P2O5', lockedCoefficient: null }],
  },
  {
    id: 'kmno4',
    title: '高锰酸钾受热分解',
    description: '元素较多，适合练习逐元素核对；KMnO4 已锁定系数作为提示。',
    maxCoefficient: 10,
    left: [{ formula: 'KMnO4', lockedCoefficient: 2 }],
    right: [
      { formula: 'K2MnO4', lockedCoefficient: null },
      { formula: 'MnO2', lockedCoefficient: null },
      { formula: 'O2', lockedCoefficient: null },
    ],
  },
  {
    id: 'calcium-hydroxide',
    title: '石灰水检验二氧化碳',
    description: '练习括号组合 Ca(OH)2：括号整体带下标。',
    maxCoefficient: 10,
    left: [
      { formula: 'Ca(OH)2', lockedCoefficient: null },
      { formula: 'CO2', lockedCoefficient: null },
    ],
    right: [
      { formula: 'CaCO3', lockedCoefficient: null },
      { formula: 'H2O', lockedCoefficient: null },
    ],
  },
  {
    id: 'iron-sulfate',
    title: '铁与硫酸铜置换',
    description: '注意 Fe2(SO4)3 中括号下标 3 与系数是两回事。',
    maxCoefficient: 10,
    left: [
      { formula: 'Fe', lockedCoefficient: null },
      { formula: 'CuSO4', lockedCoefficient: null },
    ],
    right: [
      { formula: 'Fe2(SO4)3', lockedCoefficient: null },
      { formula: 'Cu', lockedCoefficient: null },
    ],
  },
  {
    id: 'multi-carbon',
    title: '多解练习：碳的两条氧化路径',
    description:
      '同时生成 CO 与 CO2，配平方式不止一组。试着找出两组互不成倍数的系数。',
    maxCoefficient: 8,
    left: [
      { formula: 'C', lockedCoefficient: null },
      { formula: 'O2', lockedCoefficient: null },
    ],
    right: [
      { formula: 'CO', lockedCoefficient: null },
      { formula: 'CO2', lockedCoefficient: null },
    ],
  },
  {
    id: 'multi-iron-oxide',
    title: '多解练习：铁的两种氧化物',
    description:
      'FeO 与 Fe2O3 同时生成，存在两组互不成倍数的独立解；O2 = 5 已锁定作为课堂提示。',
    maxCoefficient: 12,
    left: [
      { formula: 'Fe', lockedCoefficient: null },
      { formula: 'O2', lockedCoefficient: 5 },
    ],
    right: [
      { formula: 'FeO', lockedCoefficient: null },
      { formula: 'Fe2O3', lockedCoefficient: null },
    ],
  },
]

export function instantiateExercise(preset: ExercisePreset): EquationState {
  termSeq = 0
  return {
    id: preset.id,
    title: preset.title,
    maxCoefficient: preset.maxCoefficient,
    left: preset.left.map((p) => makeTerm(p.formula, p.lockedCoefficient)),
    right: preset.right.map((p) => makeTerm(p.formula, p.lockedCoefficient)),
  }
}
