/**
 * 本地虚构标本数据。
 * 全部条目由确定性种子生成，刷新页面后内容稳定；
 * 运行期的插入 / 删除只发生在内存里的 MockCatalogDB，「重置数据」可还原。
 */
import { mulberry32, type Specimen } from '../core/catalog'

interface Token {
  zh: string
  py: string
}

const COLORS: Token[] = [
  { zh: '青', py: 'qing' },
  { zh: '玄', py: 'xuan' },
  { zh: '赤', py: 'chi' },
  { zh: '碧', py: 'bi' },
  { zh: '素', py: 'su' },
  { zh: '丹', py: 'dan' },
  { zh: '苍', py: 'cang' },
  { zh: '紫', py: 'zi' },
  { zh: '金', py: 'jin' },
  { zh: '月', py: 'yue' },
  { zh: '墨', py: 'mo' },
  { zh: '绛', py: 'jiang' },
]

const MATERIALS: Token[] = [
  { zh: '晶', py: 'jing' },
  { zh: '髓', py: 'sui' },
  { zh: '珀', py: 'po' },
  { zh: '岩', py: 'yan' },
  { zh: '玉', py: 'yu' },
  { zh: '砂', py: 'sha' },
  { zh: '磷', py: 'lin' },
  { zh: '瑚', py: 'hu' },
  { zh: '烬', py: 'jin' },
  { zh: '铜', py: 'tong' },
  { zh: '硅', py: 'gui' },
  { zh: '盐', py: 'yan' },
]

const FORMS: Token[] = [
  { zh: '簇', py: 'cu' },
  { zh: '核', py: 'he' },
  { zh: '纹', py: 'wen' },
  { zh: '脉', py: 'mai' },
  { zh: '壳', py: 'ke' },
  { zh: '珠', py: 'zhu' },
  { zh: '柱', py: 'zhu' },
  { zh: '层', py: 'ceng' },
  { zh: '芽', py: 'ya' },
  { zh: '印', py: 'yin' },
]

const CATEGORIES = ['矿物晶体', '古生物化石', '天外来石', '深海标本', '奇异植物', '微观结构'] as const

const ERAS = [
  '寒武纪早期', '奥陶纪', '志留纪', '泥盆纪', '石炭纪', '二叠纪',
  '三叠纪', '侏罗纪', '白垩纪', '古近纪', '新近纪', '第四纪',
  '形成于约 46 亿年前', '年代待测',
]

const ORIGINS = [
  '雾岭褶皱带北坡', '沉沙盆地 7 号井', '鲸落海沟 1200 米', '赤铁峡谷东麓',
  '霜封苔原冻土层', '珊瑚裂谷热泉口', '旧河道砾石层', '星坠坑外缘',
  '青岱山花岗岩裂隙', '潮间带玄武岩柱', '云杉林腐殖层', '盐湖结晶棚',
  '深部钻孔 ZK-12', '溶洞暗河出口',
]

const RARITIES: Specimen['rarity'][] = ['常见', '常见', '常见', '稀有', '稀有', '极珍']

const TAG_POOL = [
  '需恒温保存', '易潮解', '含荧光反应', '有磁性', '伴生矿', '完整度高',
  '微体化石', '年纹清晰', '色带分层', '野外原地埋藏', '修复过', '待复测',
  '适合微距拍摄', '窄屏长说明样例',
]

const SUMMARY_TEMPLATES = [
  '一块{color}{material}与{form}共生的虚构标本，{origin}采集，{era}层位。',
  '编号 {code}：{category}类，呈现典型的{color}色调与{form}结构，登记状态为{rarity}。',
  '来自{origin}的{category}，{era}；表面{material}纹理在侧光下尤为明显。',
  '馆藏虚构条目：{name}，伴生矿物与包裹体丰富，适合作为分批加载与定位演练的数据。',
]

const DESCRIPTION_SENTENCES = [
  '标本整体呈不规则团块，最大径约 {size} 厘米，断裂面可见清晰的同心环带与放射状晶簇。',
  '在十倍放大镜下，{material}颗粒沿{form}方向定向排列，局部保留了原始沉积的层理痕迹。',
  '显微切片中可观察到两类共生结构：一类为自形晶，另一类为交代残余，二者边界呈港湾状。',
  '采集时记录的现场温度为 {temp}℃、相对湿度 {humidity}%，标本经无水乙醇与硅胶两步干燥后入库。',
  '拉曼光谱初筛显示主峰位于 {peak} cm⁻¹，与已知矿物谱图存在偏移，推测含微量替代离子。',
  '养护要求：避免直射光与骤冷骤热，展陈时湿度控制在 40%–55%，清洁只能使用软毛刷与吹气球。',
  '本条目为前端演练用的虚构数据，不对应任何真实馆藏；所有产地、年代与检测数值均为程序生成。',
]

function pick<T>(rnd: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rnd() * arr.length)]
}

function pad(n: number, len = 4): string {
  return String(n).padStart(len, '0')
}

/** 生成一段带超长无空格串的长说明，专门用于窄屏换行与高度变化演练 */
function buildLongDescription(rnd: () => number, seq: number, name: string, code: string): string {
  const sentences = DESCRIPTION_SENTENCES.map((tpl) =>
    tpl
      .replace('{size}', (8 + rnd() * 26).toFixed(1))
      .replace('{temp}', (12 + rnd() * 18).toFixed(1))
      .replace('{humidity}', String(30 + Math.floor(rnd() * 50)))
      .replace('{peak}', String(280 + Math.floor(rnd() * 900)))
      .replaceAll('{material}', pick(rnd, MATERIALS).zh)
      .replaceAll('{form}', pick(rnd, FORMS).zh),
  )
  // 固定追加一条超长追溯码：包含连续拉丁字母数字，窄屏必须能断行
  const longToken = `XQ-${(seq * 7919).toString(16).toUpperCase().padStart(8, '0')}-7F3A9C2E4B8D1A6F90C277E4B5D1A803-TRACE`
  return [
    sentences.slice(0, 3).join(''),
    sentences.slice(3, 6).join(''),
    `${name}（${code}）的完整建档说明：${sentences[6]} 追溯码 ${longToken}；该段刻意包含超长无空格标识，用于验证 390px 窄屏下 overflow-wrap 与卡片高度随展开变化时，滚动锚定不会把正在查看的卡片带走。`,
  ].join('\n\n')
}

export const SEED_COUNT = 300
/** 两条固定的「超长说明」样例，便于试用脚本直接点名 */
export const LONG_SAMPLE_IDS = ['sp-0007', 'sp-0013']

export function generateSeedSpecimens(count = SEED_COUNT): Specimen[] {
  const rnd = mulberry32(20261208)
  const list: Specimen[] = []

  for (let seq = 1; seq <= count; seq += 1) {
    const color = pick(rnd, COLORS)
    const material = pick(rnd, MATERIALS)
    const form = pick(rnd, FORMS)
    const category = pick(rnd, CATEGORIES)
    const era = pick(rnd, ERAS)
    const origin = pick(rnd, ORIGINS)
    const rarity = pick(rnd, RARITIES)
    const code = `TL-${pad(seq)}`
    const name = `${color.zh}${material.zh}${form.zh}`
    // 拼音键由词素拼接；末尾保留序号兜底，使名称排序与编号排序明显不同且顺序确定
    const extra = pick(rnd, FORMS)
    const nameKey = `${color.py}${material.py}${form.py}-${extra.py}-${pad(seq, 4)}`

    const summary = pick(rnd, SUMMARY_TEMPLATES)
      .replaceAll('{name}', name)
      .replaceAll('{color}', color.zh)
      .replaceAll('{material}', material.zh)
      .replaceAll('{form}', form.zh)
      .replace('{origin}', origin)
      .replace('{era}', era)
      .replace('{code}', code)
      .replace('{category}', category)
      .replace('{rarity}', rarity)

    const isLongSample = LONG_SAMPLE_IDS.includes(`sp-${pad(seq, 4)}`)
    const description = isLongSample
      ? buildLongDescription(rnd, seq, name, code)
      : [
          DESCRIPTION_SENTENCES[0]
            .replace('{size}', (8 + rnd() * 26).toFixed(1))
            .replaceAll('{material}', material.zh)
            .replaceAll('{form}', form.zh),
          DESCRIPTION_SENTENCES[1].replaceAll('{material}', material.zh).replaceAll('{form}', form.zh),
          DESCRIPTION_SENTENCES[2].replaceAll('{material}', material.zh),
          `本条目为前端演练用虚构数据（${code}），产地「${origin}」、层位「${era}」均为程序生成。`,
        ].join('')

    const tags = new Set<string>()
    const tagCount = 2 + Math.floor(rnd() * 3)
    while (tags.size < tagCount) {
      tags.add(pick(rnd, TAG_POOL))
    }
    if (isLongSample) tags.add('窄屏长说明样例')

    list.push({
      id: `sp-${pad(seq, 4)}`,
      code,
      name,
      nameKey,
      category,
      era,
      origin,
      summary,
      description,
      tags: [...tags],
      hue: Math.floor(rnd() * 360),
      rarity,
    })
  }

  return list
}

/** 构造一条运行期新插入的标本（id / code 不与种子冲突） */
export function createInsertedSpecimen(serial: number): Specimen {
  const rnd = mulberry32(9000 + serial)
  const color = pick(rnd, COLORS)
  const material = pick(rnd, MATERIALS)
  const form = pick(rnd, FORMS)
  const now = new Date()
  const stamp = `${now.getMonth() + 1}${now.getDate()}-${String(serial).padStart(3, '0')}`
  return {
    id: `sp-local-${serial}`,
    code: `TL-N${stamp}`,
    name: `新藏·${color.zh}${material.zh}${form.zh}`,
    nameKey: `xinzang-${color.py}${material.py}${form.py}-local${serial}`,
    category: '新入藏标本',
    era: '演练期间插入',
    origin: '演练控制台（本地内存数据）',
    summary: '这是在详情页停留期间由「数据演练」插入的条目，用于验证返回列表时仍能按记录找回。',
    description:
      '该标本由前端演练控制台在运行期插入 MockCatalogDB，仅存在于当前页面内存中；刷新或点击「重置本地数据」后消失。\n\n' +
      '它的编号使用 TL-N 前缀，不会与种子数据的 TL-0001 形式冲突；在两种排序下都会参与分页与锚点解析。',
    tags: ['运行期插入', '演练数据'],
    hue: 152 + Math.floor(rnd() * 40),
    rarity: '稀有',
  }
}
