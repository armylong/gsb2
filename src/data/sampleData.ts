import type { LegacyEntry, Plaque, Zone } from '../types'

// 两个展区: 中部园林 / 西部园林(新展区)
export const zones: Zone[] = [
  {
    id: 'central',
    name: '中部园林展区',
    intro: '以明清文人园为主, 牌匾多为厅堂旧物, 讲究典出与书风并重。',
  },
  {
    id: 'west',
    name: '西部园林展区',
    intro: '新辟展区, 收纳由中部调整过来的山林题匾, 以及形制少见的杂形匾。',
  },
]

export const plaques: Plaque[] = [
  {
    id: 'yuanxiangtang',
    zoneId: 'central',
    title: '远香堂',
    dynasty: '清 · 乾隆',
    calligrapher: '佚名',
    shape: 'horizontal',
    location: '远香堂南檐',
    description:
      '取周敦颐《爱莲说》「香远益清」之意。匾为楠木底, 阴刻填石绿, 字势端正, 是园中体量最大的厅堂匾。',
  },
  {
    id: 'mingyilou',
    zoneId: 'central',
    title: '明瑟楼',
    dynasty: '清 · 嘉庆',
    calligrapher: '钱大昕',
    shape: 'horizontal',
    location: '明瑟楼二层',
    description:
      '「明瑟」取水木明瑟之意, 记楼前溪水清浅。行书带隶意, 边框雕回纹, 与楼内落地罩风格一致。',
  },
  {
    id: 'hanguang',
    zoneId: 'central',
    title: '涵青',
    dynasty: '明 · 天启',
    calligrapher: '陈继儒',
    shape: 'vertical',
    location: '涵青亭东柱',
    description:
      '竖匾一方, 字大逾尺。「涵青」二字写池水涵天一色, 落款小字三行, 是馆内年代最早的题匾之一。',
  },
  {
    id: 'xiaofeihong',
    zoneId: 'central',
    title: '小飞虹',
    dynasty: '清 · 康熙',
    calligrapher: '汪琬',
    shape: 'horizontal',
    location: '小飞虹桥廊',
    description:
      '悬于全园唯一廊桥之上, 取鲍照「飞虹眺秦河」句意。匾身随廊势略作弧形, 贴金已大半剥落。',
  },
  {
    id: 'tingyu',
    zoneId: 'central',
    title: '听雨',
    dynasty: '清 · 乾隆',
    calligrapher: '佚名',
    shape: 'fan',
    location: '听雨轩',
    description:
      '扇形小匾, 呼应轩前芭蕉听雨。此件资料接口加载刻意放慢, 用于演示快速后退时的焦点竞争。',
    slow: true,
  },
  {
    id: 'zhenyi',
    zoneId: 'central',
    title: '真意',
    dynasty: '明 · 崇祯',
    calligrapher: '文震亨',
    shape: 'vertical',
    location: '真意亭',
    description:
      '取陶渊明「此中有真意」之句。木面髹黑漆, 字作阴文描金, 经近年修整后金漆略有色差。',
  },
  // ---- 西部展区 ----
  {
    id: 'jianshan',
    zoneId: 'west',
    title: '见山',
    dynasty: '清 · 雍正',
    calligrapher: '高凤翰',
    shape: 'horizontal',
    location: '见山楼',
    description:
      '取「悠然见南山」意。原在中部展区, 随西部山林片区开放整体调整过来, 老链接仍可访问。',
  },
  {
    id: 'wofeng',
    zoneId: 'west',
    title: '卧枫',
    dynasty: '清 · 乾隆',
    calligrapher: '郑燮',
    shape: 'gourd',
    location: '卧枫榭',
    description:
      '葫芦形杂匾, 六分半书。榭旁两株老枫入秋最盛, 匾随枫名, 是西部展区的标志性小品。',
  },
  {
    id: 'liuyun',
    zoneId: 'west',
    title: '留云',
    dynasty: '民国',
    calligrapher: '吴昌硕',
    shape: 'horizontal',
    location: '留云阁',
    description:
      '石鼓笔法入楷, 浑厚苍劲。西部建区时入藏, 与阁前假山互为对景。',
  },
  {
    id: 'xishang',
    zoneId: 'west',
    title: '溪上',
    dynasty: '清 · 道光',
    calligrapher: '佚名',
    shape: 'vertical',
    location: '溪上草堂',
    description:
      '素木无漆, 行楷瘦硬。草堂临溪而建, 开窗即闻水声, 匾文与建筑形制都以简淡为旨。',
  },
]

// 老链接登记: 两套样例分别对应「移到新展区」与「撤下」
export const legacyEntries: LegacyEntry[] = [
  {
    oldId: 'jianshan-old',
    oldTitle: '见山(中部旧藏)',
    oldZoneId: 'central',
    status: 'moved',
    newId: 'jianshan',
    note: '西部山林片区开放后, 此匾于 2026 年春整体移至西部园林展区, 原悬挂位改为说明牌。',
  },
  {
    oldId: 'canglang-retired',
    oldTitle: '沧浪',
    oldZoneId: 'central',
    status: 'withdrawn',
    note: '此匾木胎开裂, 2026 年起撤展送修, 归期未定。线上资料同步下线, 修复期间仅保留登记信息。',
  },
]
