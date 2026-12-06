import type { RegionFormat } from './types'

/** 共用字段：切换格式时值直接带过去 */
export const SHARED_KEYS = ['recipient', 'street', 'house'] as const

export const FORMATS: RegionFormat[] = [
  {
    id: 'cuiyu',
    name: '翠屿群岛',
    description: '先填岛区，再填街道与门牌；邮码为 6 位数字。',
    hasPostalCode: true,
    fields: [
      { key: 'recipient', label: '收件人', meaning: '展品接收人姓名或单位', required: true, shared: true, placeholder: '林晚舟' },
      { key: 'zone', label: '岛区', meaning: '群岛行政区划（岛名），不是投递分区', required: true, placeholder: '北瑚岛' },
      { key: 'street', label: '街道', meaning: '岛屿内部街道名', required: true, shared: true, placeholder: '珊瑚路 Coral Rd.' },
      { key: 'house', label: '门牌', meaning: '门牌号，可含栋/单元/室，较长时邮签自动折行', required: true, shared: true, placeholder: '12 号院 3 栋 2 单元 501 室' },
      { key: 'postal', label: '邮码', meaning: '6 位数字邮码', required: true, pattern: /^\d{6}$/, patternHint: '邮码应为 6 位数字，如 527310', labelPrefix: '邮码：', placeholder: '527310' },
    ],
    labelLines: [['recipient'], ['zone'], ['street', 'house'], ['postal']],
    sample: [
      '林晚舟 Aurora Lin',
      '北瑚岛',
      '珊瑚路 Coral Rd.',
      '12 号院 3 栋 2 单元 5 层 501 室（西门内侧展品收发处）',
      '527310',
    ].join('\n'),
  },
  {
    id: 'kaiser',
    name: '凯泽走廊',
    description: '门牌在前、街道在后；使用区段短编号，没有邮码。',
    hasPostalCode: false,
    fields: [
      { key: 'recipient', label: '收件人', meaning: '展品接收人姓名或单位', required: true, shared: true, placeholder: 'A. 陈默' },
      { key: 'sector', label: '区段码', meaning: '走廊区段短编号，字母+横杠+数字', required: true, pattern: /^[A-Z]{1,2}-\d{1,2}$/, patternHint: '区段码形如 KD-7（1~2 个大写字母、横杠、1~2 位数字）', labelPrefix: '区段：', placeholder: 'KD-7' },
      { key: 'house', label: '门牌', meaning: '门牌号，邮签上排在街道之前', required: true, shared: true, placeholder: '9 号' },
      { key: 'street', label: '街道', meaning: '走廊内街道名，邮签上排在门牌之后', required: true, shared: true, placeholder: '悬索巷' },
    ],
    labelLines: [['recipient'], ['house', 'street'], ['sector']],
    sample: [
      'A. 陈默',
      'KD-7',
      '9 号 悬索巷',
      '灯塔街 Beacon St.',
    ].join('\n'),
  },
  {
    id: 'morrow',
    name: '莫罗盆地',
    description: '邮码为 MB- 开头；「投递分区」与翠屿的「岛区」同名不同义。',
    hasPostalCode: true,
    fields: [
      { key: 'recipient', label: '收件人', meaning: '展品接收人姓名或单位', required: true, shared: true, placeholder: '周野' },
      { key: 'postal', label: '盆地邮码', meaning: 'MB- 加 4 位数字', required: true, pattern: /^MB-\d{4}$/, patternHint: '盆地邮码形如 MB-2049', labelPrefix: '邮码：', placeholder: 'MB-2049' },
      { key: 'city', label: '城镇', meaning: '盆地内城镇名', required: true, placeholder: '砾石镇' },
      { key: 'zone', label: '投递分区', meaning: '邮局划分的投递片区，不是行政区划', required: true, placeholder: '南投递分区' },
      { key: 'street', label: '街道', meaning: '城镇内街道名', required: true, shared: true, placeholder: '风车路 Windmill Rd.' },
      { key: 'house', label: '门牌', meaning: '门牌号', required: true, shared: true, placeholder: '7 号' },
    ],
    labelLines: [['recipient'], ['city', 'zone'], ['street', 'house'], ['postal']],
    sample: [
      'MB-2049',
      '周野',
      '砾石镇',
      '南投递分区',
      '风车路 Windmill Rd.',
      '7 号',
    ].join('\n'),
  },
]

export function formatById(id: string): RegionFormat {
  const f = FORMATS.find((f) => f.id === id)
  if (!f) throw new Error(`未知地区格式: ${id}`)
  return f
}
