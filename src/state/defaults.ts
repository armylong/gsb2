import type { AppData, Rule, Label } from './types'

let seq = 0
export function uid(prefix: string): string {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq}`
}

export const DEFAULT_RULES: Rule[] = [
  {
    id: 'rule-chenghu',
    name: '旧称呼改中性表述',
    find: '旧称呼：[*]（先生',
    replace: '展品说明：$1（老师',
    literalsOnly: false,
    enabled: true,
  },
  {
    id: 'rule-qing',
    name: '清代→清朝（带通配）',
    find: '清?',
    replace: '清朝',
    literalsOnly: false,
    enabled: true,
  },
  {
    id: 'rule-100',
    name: '通配符当普通字符：100%',
    find: '100%',
    replace: '全部',
    literalsOnly: true,
    enabled: true,
  },
  {
    id: 'rule-multi-short',
    name: '短片段：单字标记【?】',
    find: '【[?]】',
    replace: '（$1）',
    literalsOnly: false,
    enabled: true,
  },
  {
    id: 'rule-multi-long',
    name: '长片段：任意长度标记【*】',
    find: '【[*]】',
    replace: '〈$1〉',
    literalsOnly: false,
    enabled: true,
  },
  {
    id: 'rule-chenghu-short',
    name: '短片段演示重叠（旧称呼→说明）',
    find: '旧称呼',
    replace: '说明',
    literalsOnly: false,
    enabled: true,
  },
  {
    id: 'rule-no-hit',
    name: '不会命中的示例规则',
    find: '大唐永徽',
    replace: '唐永徽',
    literalsOnly: false,
    enabled: true,
  },
]

export const DEFAULT_LABELS: Label[] = [
  {
    id: 'label-1',
    title: '一号展签·青花罐',
    body: '旧称呼：青花缠枝罐（先生旧藏）。清代景德镇民窑作品，保存完好度 100%。',
  },
  {
    id: 'label-2',
    title: '二号展签·书画册页',
    body: '旧称呼：山水册页（女士捐赠），清代宫廷画家手笔。标记【珍】与【暂不公开展出】，两处标记请保留。',
  },
  {
    id: 'label-3',
    title: '三号展签·青铜鼎',
    body: '西周青铜鼎，铭文清晰。本签不含任何旧称呼，是“不会命中”规则的对照样本。附录标记【甲】与【甲乙丙】。',
  },
]

export function defaultData(): AppData {
  return {
    version: 1,
    rules: DEFAULT_RULES.map((r) => ({ ...r })),
    labels: DEFAULT_LABELS.map((l) => ({ ...l })),
    history: [],
  }
}
