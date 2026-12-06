/**
 * 教具词库与演示数据。
 *
 * 这里模拟「教具试用表」背后的内置词库：每一项教具都有一个规范名，
 * 以及一线老师常用的同义名 / 俗称 / 简写。任何一个名字都能检索到同一项，
 * 标签去重时以 canonicalId 为准，而不是只比较字面文字。
 */

export interface CatalogItem {
  /** 规范项 id，同义名归并的唯一依据 */
  id: string
  /** 规范名 */
  name: string
  /** 同义名 / 俗称 / 简写（均为中文常用写法） */
  aliases: string[]
  /** 分类，用于建议副标题 */
  category: string
}

export const CATALOG: CatalogItem[] = [
  {
    id: 'cat-ruler',
    name: '直尺',
    aliases: ['尺子', '格尺', '学生尺', '钢尺', '直尺子'],
    category: '长度测量',
  },
  {
    id: 'cat-triangle',
    name: '三角尺',
    aliases: ['三角板', '三角规', '直角三角尺', '等腰三角尺'],
    category: '长度测量',
  },
  {
    id: 'cat-protractor',
    name: '量角器',
    aliases: ['半圆仪', '角度尺', '半圆量角器'],
    category: '角度测量',
  },
  {
    id: 'cat-compass',
    name: '圆规',
    aliases: ['圆规尺', '画图圆规', '两用圆规'],
    category: '绘图工具',
  },
  {
    id: 'cat-abacus',
    name: '算盘',
    aliases: ['珠算算盘', '小算盘', '五珠算盘'],
    category: '数与计算',
  },
  {
    id: 'cat-counter',
    name: '计数器',
    aliases: ['计算架', '数数器', '数位计数器', '档位计数器'],
    category: '数与计算',
  },
  {
    id: 'cat-counting-sticks',
    name: '计数小棒',
    aliases: ['小棒', '数数棒', '算术棒', '计数棒'],
    category: '数与计算',
  },
  {
    id: 'cat-spring-scale',
    name: '弹簧测力计',
    aliases: ['弹簧秤', '测力器', '弹簧测力器', '条形测力计'],
    category: '力学测量',
  },
  {
    id: 'cat-stopwatch',
    name: '秒表',
    aliases: ['停表', '计时器', '机械秒表', '电子秒表'],
    category: '时间测量',
  },
  {
    id: 'cat-thermometer',
    name: '温度计',
    aliases: ['寒暑表', '气温计', '红液温度计'],
    category: '温度测量',
  },
  {
    id: 'cat-graduated-cylinder',
    name: '量筒',
    aliases: ['量筒', '刻度量筒', '塑料量筒'],
    category: '容积测量',
  },
  {
    id: 'cat-beaker',
    name: '烧杯',
    aliases: ['玻璃烧杯', '刻度烧杯'],
    category: '容积测量',
  },
  {
    id: 'cat-magnet',
    name: '磁铁',
    aliases: ['吸铁石', '磁石', '条形磁铁', '马蹄形磁铁'],
    category: '磁学',
  },
  {
    id: 'cat-prism',
    name: '三棱镜',
    aliases: ['棱镜', '光学棱镜', '三棱镜组'],
    category: '光学',
  },
  {
    id: 'cat-microscope',
    name: '显微镜',
    aliases: ['生物显微镜', '学生显微镜', '显微放大镜'],
    category: '光学',
  },
  {
    id: 'cat-globe',
    name: '地球仪',
    aliases: ['地球仪模型', '教学地球仪', '政区地球仪'],
    category: '地理',
  },
  {
    id: 'cat-grid-paper',
    name: '方格纸',
    aliases: ['坐标纸', '格子纸', '方格坐标纸'],
    category: '绘图耗材',
  },
  {
    id: 'cat-tangram',
    name: '七巧板',
    aliases: ['七巧图', '智慧板', '拼图七巧板'],
    category: '图形与几何',
  },
  {
    id: 'cat-geometry-model',
    name: '几何模型',
    aliases: ['立体几何模型', '几何体套装', '几何形体模型'],
    category: '图形与几何',
  },
  {
    id: 'cat-pinyin-cards',
    name: '拼音卡片',
    aliases: ['拼音卡', '汉语拼音卡', '声母韵母卡'],
    category: '语文',
  },
  {
    id: 'cat-word-cards',
    name: '识字卡片',
    aliases: ['认字卡', '生字卡', '汉字卡片', '识字卡'],
    category: '语文',
  },
  {
    id: 'cat-identity-matrix',
    name: '乘法口诀表',
    aliases: ['九九乘法表', '口诀表', '乘法表'],
    category: '数与计算',
  },
  {
    id: 'cat-clock-model',
    name: '钟面模型',
    aliases: ['钟表模型', '时钟教具', '认识时钟模型'],
    category: '时间认知',
  },
  {
    id: 'cat-ruler-set',
    name: '绘图尺套装',
    aliases: ['尺子套装', '四件套尺', '尺规套装'],
    category: '绘图工具',
  },
]

/** 规范化检索键：NFKC + 去空白 + 小写，方便中文里夹带空格 / 全角字符时仍能命中 */
export function normalizeKey(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\s　]+/g, '')
    .toLowerCase()
}

/** 检索索引：任意规范名 / 同义名 -> 规范项 */
export interface CatalogIndex {
  byKey: Map<string, CatalogItem>
  byId: Map<string, CatalogItem>
}

export function buildCatalogIndex(items: CatalogItem[] = CATALOG): CatalogIndex {
  const byKey = new Map<string, CatalogItem>()
  const byId = new Map<string, CatalogItem>()
  for (const item of items) {
    byId.set(item.id, item)
    const names = [item.name, ...item.aliases]
    for (const name of names) {
      const key = normalizeKey(name)
      // 数据自身保证不冲突；后写不覆盖，避免一个键悄悄指向两项
      if (!byKey.has(key)) byKey.set(key, item)
    }
  }
  return { byKey, byId }
}

export const CATALOG_INDEX = buildCatalogIndex()

/**
 * 第二套建议源：教研组私下沉淀的「别名库」。
 * 里面既有能对应到内置词库的旧称，也有纯自造的教研组叫法。
 */
export interface AliasPoolEntry {
  word: string
  canonicalId?: string
  note?: string
  popularity: number
}

export const ALIAS_POOL: AliasPoolEntry[] = [
  { word: '三角板', canonicalId: 'cat-triangle', note: '教研组沿用旧称', popularity: 98 },
  { word: '半圆仪', canonicalId: 'cat-protractor', note: '老教师习惯叫法', popularity: 90 },
  { word: '吸铁石', canonicalId: 'cat-magnet', note: '口语俗称', popularity: 95 },
  { word: '磁石', canonicalId: 'cat-magnet', note: '口语俗称', popularity: 70 },
  { word: '停表', canonicalId: 'cat-stopwatch', note: '实验室旧称', popularity: 88 },
  { word: '计时器', canonicalId: 'cat-stopwatch', note: '与秒表同物', popularity: 84 },
  { word: '寒暑表', canonicalId: 'cat-thermometer', note: '自然课旧称', popularity: 76 },
  { word: '坐标纸', canonicalId: 'cat-grid-paper', note: '数学作图用', popularity: 81 },
  { word: '七巧图', canonicalId: 'cat-tangram', note: '七巧板别名', popularity: 66 },
  { word: '计算架', canonicalId: 'cat-counter', note: '低年级常用', popularity: 79 },
  { word: '数数棒', canonicalId: 'cat-counting-sticks', note: '一年级标配', popularity: 87 },
  { word: '拼音卡', canonicalId: 'cat-pinyin-cards', note: '语文组简称', popularity: 92 },
  { word: '认字卡', canonicalId: 'cat-word-cards', note: '语文组简称', popularity: 83 },
  { word: '棱镜', canonicalId: 'cat-prism', note: '科学课简称', popularity: 74 },
  { word: '地球仪模型', canonicalId: 'cat-globe', note: '采购清单写法', popularity: 69 },
  { word: '九九表', canonicalId: 'cat-identity-matrix', note: '乘法口诀表简称', popularity: 72 },
  { word: '钟面', canonicalId: 'cat-clock-model', note: '认识时间用', popularity: 65 },
  { word: '尺规四件套', canonicalId: 'cat-ruler-set', note: '采购套装叫法', popularity: 58 },
  { word: '弹簧秤', canonicalId: 'cat-spring-scale', note: '力学实验旧称', popularity: 89 },
  { word: '算盘珠子', canonicalId: 'cat-abacus', note: '口语', popularity: 40 },
  { word: '口算牌', note: '教研组自造短名（无规范项）', popularity: 61 },
  { word: '识图卡', note: '教研组自造短名（无规范项）', popularity: 55 },
  { word: '小组共用尺', note: '教研组自造短名（无规范项）', popularity: 47 },
  { word: '试听教具包', note: '试用批次统称（无规范项）', popularity: 52 },
]

/** 主表单「模拟粘入」示例：包含新词、同义重名、与已有标签重名、连续分隔符产生的两个空项 */
export const MAIN_PASTE_SAMPLE = '直尺，尺子，三角尺、三角板；；半圆仪，，弹簧秤'

/** 侧栏「模拟粘入」示例 */
export const SIDE_PASTE_SAMPLE = '吸铁石、磁石，停表；口算牌,, 认字卡；；'
