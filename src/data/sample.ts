/**
 * 内置示例稿件：几份角色名单 + 两幕台词。
 * 刻意覆盖需求里的特殊情形：
 *  - 重复角色名：两个「张磊」（大张磊 / 小张磊）、同段多次出现的「张磊」「乐」
 *  - 中英文混写：Alice 爱丽丝、Leo 李奥、整句英文
 *  - 组合字符：Chloe + U+0301（Chloé）、Zo e + U+0308（Zoë）
 *  - 跨行文本：含 \n 的台词段
 *  - 多音字姓氏：解 Xiè / 单 Shàn / 仇 Qiú / 尉迟 Yùchí
 *  - 同事建议标法：与现有标法重叠、读音分写风格不同，可对比可采用
 */
import type { Paragraph, ParagraphKind, Proposal, ScriptDoc } from '../core/types'
import { findAnchor, uid } from '../core/text'

interface SeedMark {
  anchor: string
  reading: string
  occurrence?: number
}

interface SeedProposal {
  author: string
  title: string
  note: string
  marks: SeedMark[]
}

interface SeedParagraph {
  id: string
  kind: ParagraphKind
  label: string
  text: string
  marks?: SeedMark[]
  proposals?: SeedProposal[]
}

interface SeedDoc {
  id: string
  title: string
  subtitle: string
  paragraphs: SeedParagraph[]
}

/** Chloé = C h l o e + 组合锐音符 U+0301 */
const CHLOE = 'Chloé'
/** Zoë = Z o e + 组合分音符 U+0308 */
const ZOE = 'Zoë'

const SEED_DOCS: SeedDoc[] = [
  {
    id: 'doc-cast',
    title: '《灯下同名》社团角色名单',
    subtitle: '戏剧社 2026 冬季公演 · 演员表与人名读音表',
    paragraphs: [
      {
        id: 'p-cast-lindaiyu',
        kind: 'cast',
        label: '名单 · 主角',
        text: '林黛玉 —— 女主角，寄居荣国府的表小姐，诗社号「潇湘妃子」。',
        marks: [{ anchor: '林黛玉', reading: 'Lín Dàiyù' }],
        proposals: [
          {
            author: '导演 · 阿May',
            title: '按字分写版',
            note: '演员要逐字念，建议拼音按字拆开，声调标全。',
            marks: [{ anchor: '林黛玉', reading: 'Lín Dài Yù' }],
          },
        ],
      },
      {
        id: 'p-cast-jiabaoyu',
        kind: 'cast',
        label: '名单 · 主角',
        text: '贾宝玉 —— 荣国府二公子，衔玉而生，最怕仕途经济。',
        marks: [{ anchor: '贾宝玉', reading: 'Jiǎ Bǎoyù' }],
      },
      {
        id: 'p-cast-xuebaochai',
        kind: 'cast',
        label: '名单 · 主角',
        text: '薛宝钗 —— 薛姨妈之女，端庄周全，诗社号「蘅芜君」。',
        marks: [{ anchor: '薛宝钗', reading: 'Xuē Bǎochāi' }],
      },
      {
        id: 'p-cast-wangxifeng',
        kind: 'cast',
        label: '名单 · 管家',
        text: '王熙凤 —— 荣国府管家奶奶，未语先笑，人称「凤辣子」。',
        marks: [{ anchor: '王熙凤', reading: 'Wáng Xīfèng' }],
      },
      {
        id: 'p-cast-zhanglei-big',
        kind: 'cast',
        label: '名单 · 重复角色名（一）',
        text: '张磊（大张磊）—— 戏剧社社长，男，负责统筹与开票。',
        marks: [{ anchor: '张磊', reading: 'Zhāng Lěi' }],
      },
      {
        id: 'p-cast-zhanglei-small',
        kind: 'cast',
        label: '名单 · 重复角色名（二）',
        text: '张磊（小张磊）—— 新入社的女演员，女，负责道具与音效。',
        marks: [{ anchor: '张磊', reading: 'Zhāng Lěi' }],
      },
      {
        id: 'p-cast-alice',
        kind: 'cast',
        label: '名单 · 中英文混写',
        text: 'Alice 爱丽丝 —— 交换生，饰演来访的英国小姐。',
        marks: [
          { anchor: 'Alice', reading: 'ˈælɪs' },
          { anchor: '爱丽丝', reading: 'Àilìsī' },
        ],
      },
      {
        id: 'p-cast-leo',
        kind: 'cast',
        label: '名单 · 中英文混写',
        text: 'Leo 李奥 —— 外籍发音指导老师，每周三来排练场。',
        marks: [
          { anchor: 'Leo', reading: 'ˈliːoʊ' },
          { anchor: '李奥', reading: 'Lǐ Ào' },
        ],
      },
      {
        id: 'p-cast-chloe',
        kind: 'cast',
        label: '名单 · 含组合字符',
        text: `${CHLOE} 克洛艾 —— 法语交换生，饰演巴黎来客。（名字里的 é 是 e 加组合重音 U+0301）`,
        marks: [
          { anchor: CHLOE, reading: 'Kloˈe' },
          { anchor: '克洛艾', reading: 'Kèluò Ài' },
        ],
      },
      {
        id: 'p-cast-zoe',
        kind: 'cast',
        label: '名单 · 含组合字符',
        text: `${ZOE} 佐伊 —— 道具组志愿者，名字里的 ë 是 e 加组合分音符 U+0308。`,
        marks: [
          { anchor: ZOE, reading: 'ˈzoʊi' },
          { anchor: '佐伊', reading: 'Zuǒ Yī' },
        ],
      },
      {
        id: 'p-cast-xiedaniang',
        kind: 'cast',
        label: '名单 · 多音字姓氏',
        text: '解大娘 —— 剧场门卫，姓解（作姓氏读 Xiè），耳背但记性极好。',
        marks: [{ anchor: '解大娘', reading: 'Xiè Dàniáng' }],
      },
      {
        id: 'p-cast-shanzhanggui',
        kind: 'cast',
        label: '名单 · 多音字姓氏',
        text: '单掌柜 —— 街口茶馆老板，姓单（作姓氏读 Shàn），赞助了今晚的茶水。',
        marks: [{ anchor: '单掌柜', reading: 'Shàn Zhǎngguì' }],
      },
      {
        id: 'p-cast-qiuguanjia',
        kind: 'cast',
        label: '名单 · 多音字姓氏',
        text: '仇管家 —— 后台总管，姓仇（作姓氏读 Qiú），管着所有钥匙。',
        marks: [{ anchor: '仇管家', reading: 'Qiú Guǎnjiā' }],
      },
      {
        id: 'p-cast-lele-cat',
        kind: 'cast',
        label: '名单 · 同字异读',
        text: '乐乐 —— 社里的猫，名字两个「乐」读音不同：头一个读 Yuè，第二个读 Lè。',
        marks: [
          { anchor: '乐', occurrence: 0, reading: 'Yuè' },
          { anchor: '乐', occurrence: 1, reading: 'Lè' },
        ],
        proposals: [
          {
            author: '同事 · 小周',
            title: '猫名习惯版（两字都读 lè）',
            note: '问了喂猫的场务，大家平时都叫它 Lèle，建议把两个「乐」合成一条标注，都读 lè。',
            marks: [{ anchor: '乐乐', reading: 'Lèle' }],
          },
        ],
      },
      {
        id: 'p-cast-yuchi',
        kind: 'cast',
        label: '名单 · 复姓',
        text: '尉迟学长 —— 音控师，复姓尉迟，读 Yùchí，别叫成 Wèichí。',
        marks: [{ anchor: '尉迟', reading: 'Yùchí' }],
      },
    ],
  },
  {
    id: 'doc-act1',
    title: '《月下茶社》第一幕 · 台词',
    subtitle: '排练用台词稿 · 可直接在左侧改原文，标注会尽量跟字走',
    paragraphs: [
      {
        id: 'p-a1-scene',
        kind: 'scene',
        label: '第一幕 · 场景一 · 夜',
        text: '场景：茶社后院。檐下挂着三盏灯笼，月光落在青石板上。',
      },
      {
        id: 'p-a1-lindaiyu',
        kind: 'dialogue',
        label: '台词 1 · 林黛玉',
        text: '林黛玉：这盏灯笼的光，倒和潇湘馆旧年的那一盏一模一样。',
        marks: [{ anchor: '林黛玉', reading: 'Lín Dàiyù' }],
        proposals: [
          {
            author: '导演 · 阿May',
            title: '逐字分写版',
            note: '这句是黛玉的出场台词，字头要咬清，建议拼音按字分写。',
            marks: [{ anchor: '林黛玉', reading: 'Lín Dài Yù' }],
          },
        ],
      },
      {
        id: 'p-a1-jiabaoyu',
        kind: 'dialogue',
        label: '台词 2 · 贾宝玉',
        text: '贾宝玉：林妹妹既回来了，这茶社的月亮，也比别处圆些。',
        marks: [{ anchor: '贾宝玉', reading: 'Jiǎ Bǎoyù' }],
        proposals: [
          {
            author: '发音指导 · Leo',
            title: '声调分写版',
            note: 'Bǎo 的第三声要念满，建议写成 Jiǎ Bǎo Yù 方便断句。',
            marks: [{ anchor: '贾宝玉', reading: 'Jiǎ Bǎo Yù' }],
          },
        ],
      },
      {
        id: 'p-a1-wangxifeng',
        kind: 'dialogue',
        label: '台词 3 · 王熙凤',
        text: '王熙凤：哎哟，什么风把我们林姑娘吹来了？快给客人看茶！',
        marks: [{ anchor: '王熙凤', reading: 'Wáng Xīfèng' }],
      },
      {
        id: 'p-a1-zhanglei-mix',
        kind: 'dialogue',
        label: '台词 4 · 大张磊（同段两个张磊）',
        text: '张磊：各位安静，八点半准时对光。小张磊，道具组的灯笼齐了没有？',
        marks: [
          { anchor: '张磊', occurrence: 0, reading: 'Zhāng Lěi' },
          { anchor: '张磊', occurrence: 1, reading: 'Zhāng Lěi' },
        ],
      },
      {
        id: 'p-a1-xiaozhanglei',
        kind: 'dialogue',
        label: '台词 5 · 小张磊（中英与组合字符混写）',
        text: `张磊：齐了齐了！Alice 说她带来了法国的蜡烛，${CHLOE} 也帮忙挂灯笼。`,
        marks: [
          { anchor: '张磊', occurrence: 0, reading: 'Zhāng Lěi' },
          { anchor: 'Alice', reading: 'ˈælɪs' },
          { anchor: CHLOE, reading: 'Kloˈe' },
        ],
      },
      {
        id: 'p-a1-leo',
        kind: 'dialogue',
        label: '台词 6 · Leo',
        text: 'Leo：先别忙。爱丽丝，你那句英文台词的重音在第一个音节：AL-ice。',
        marks: [
          { anchor: 'Leo', reading: 'ˈliːoʊ' },
          { anchor: '爱丽丝', reading: 'Àilìsī' },
        ],
      },
      {
        id: 'p-a1-lele-crossline',
        kind: 'dialogue',
        label: '台词 7 · 乐乐（含跨行舞台提示）',
        text: '（乐乐跳上窗台，对着月亮叫了两声：\n「喵——今天的月光，是甜的。」）',
        marks: [
          { anchor: '乐', occurrence: 0, reading: 'Yuè' },
          { anchor: '乐', occurrence: 1, reading: 'Lè' },
        ],
        proposals: [
          {
            author: '同事 · 小周',
            title: '猫名合并版',
            note: '舞台上猫叫不需要区分两个读音，合成「乐乐 Lèle」一条就够。',
            marks: [{ anchor: '乐乐', reading: 'Lèle' }],
          },
        ],
      },
      {
        id: 'p-a1-xieqiu-crossline',
        kind: 'dialogue',
        label: '台词 8 · 解大娘 / 仇管家（跨行）',
        text: '解大娘：后院的灯坏了一盏，\n仇管家，你搬梯子来看看线路。',
        marks: [
          { anchor: '解大娘', reading: 'Xiè Dàniáng' },
          { anchor: '仇管家', reading: 'Qiú Guǎnjiā' },
        ],
      },
      {
        id: 'p-a1-group',
        kind: 'dialogue',
        label: '台词 9 · 群像收尾',
        text: `单掌柜：茶水免费！尉迟学长，音控的音乐可以起了。${ZOE}，佐伊，你们把名单再核对一遍。`,
        marks: [
          { anchor: '单掌柜', reading: 'Shàn Zhǎngguì' },
          { anchor: '尉迟', reading: 'Yùchí' },
          { anchor: ZOE, reading: 'ˈzoʊi' },
          { anchor: '佐伊', reading: 'Zuǒ Yī' },
        ],
      },
    ],
  },
  {
    id: 'doc-act2',
    title: '《同名》第二幕 · 排练场',
    subtitle: '两个张磊的对手戏 · 改稿跟位与问题定位练习稿',
    paragraphs: [
      {
        id: 'p-a2-scene',
        kind: 'scene',
        label: '第二幕 · 排练场',
        text: '排练场里，大张磊和小张磊撞了个正着。',
        marks: [
          { anchor: '张磊', occurrence: 0, reading: 'Zhāng Lěi' },
          { anchor: '张磊', occurrence: 1, reading: 'Zhāng Lěi' },
        ],
      },
      {
        id: 'p-a2-big',
        kind: 'dialogue',
        label: '台词 1 · 大张磊（同段三次「张磊」）',
        text: '张磊：我是社长张磊，负责灯光。你也是张磊？',
        marks: [
          { anchor: '张磊', occurrence: 0, reading: 'Zhāng Lěi' },
          { anchor: '张磊', occurrence: 1, reading: 'Zhāng Lěi' },
          { anchor: '张磊', occurrence: 2, reading: 'Zhāng Lěi' },
        ],
      },
      {
        id: 'p-a2-small',
        kind: 'dialogue',
        label: '台词 2 · 小张磊（同段三次「张磊」）',
        text: '张磊：我是道具组的张磊，大家叫我小张磊就好。',
        marks: [
          { anchor: '张磊', occurrence: 0, reading: 'Zhāng Lěi' },
          { anchor: '张磊', occurrence: 1, reading: 'Zhāng Lěi' },
          { anchor: '张磊', occurrence: 2, reading: 'Zhāng Lěi' },
        ],
      },
      {
        id: 'p-a2-alice-english',
        kind: 'dialogue',
        label: '台词 3 · Alice（整句英文混写）',
        text: 'Alice：If you see 张磊，tell him the cue sheet is ready. 艾丽丝在这里。',
        marks: [
          { anchor: 'Alice', reading: 'ˈælɪs' },
          { anchor: '张磊', reading: 'Zhāng Lěi' },
          { anchor: '艾丽丝', reading: 'Àilìsī' },
        ],
        proposals: [
          {
            author: '同事 · 小周',
            title: '英文读音加提示版',
            note: '给演员的稿子里把重音提示写进读音栏，Alice 标成 AL-iss 更好念。',
            marks: [
              { anchor: 'Alice', reading: 'ˈælɪs（AL-iss）' },
              { anchor: '艾丽丝', reading: 'Ài Lì Sī' },
            ],
          },
        ],
      },
      {
        id: 'p-a2-combining',
        kind: 'dialogue',
        label: '台词 4 · Chloé 与 Zoë（组合字符 + 跨行）',
        text: `${CHLOE}：Bonsoir！\n${ZOE}：你好呀，我们的名字都带组合符号，标注时可得看清楚。`,
        marks: [
          { anchor: CHLOE, reading: 'Kloˈe' },
          { anchor: ZOE, reading: 'ˈzoʊi' },
        ],
      },
    ],
  },
]

function buildParagraph(sp: SeedParagraph, now: number): Paragraph {
  const annotations = (sp.marks ?? []).map((m) => {
    const range = findAnchor(sp.text, m.anchor, m.occurrence ?? 0)
    return {
      id: uid('ann'),
      start: range.start,
      end: range.end,
      cover: sp.text.slice(range.start, range.end),
      origin: sp.text.slice(range.start, range.end),
      reading: m.reading,
      createdAt: now,
      updatedAt: now,
    }
  })

  const proposals: Proposal[] = (sp.proposals ?? []).map((pr) => {
    const items = pr.marks.map((m) => {
      const range = findAnchor(sp.text, m.anchor, m.occurrence ?? 0)
      return {
        id: uid('pi'),
        anchor: m.anchor,
        start: range.start,
        end: range.end,
        cover: sp.text.slice(range.start, range.end),
        reading: m.reading,
      }
    })
    return {
      id: uid('prop'),
      author: pr.author,
      title: pr.title,
      note: pr.note,
      baseText: sp.text,
      createdAt: now,
      items,
    }
  })

  return {
    id: sp.id,
    kind: sp.kind,
    label: sp.label,
    text: sp.text,
    annotations,
    orphans: [],
    proposals,
    adoptedProposalId: null,
  }
}

/** 生成一份全新的示例稿件（首次打开或「恢复示例」时使用） */
export function buildSampleDocs(): ScriptDoc[] {
  const now = Date.now()
  return SEED_DOCS.map((d) => ({
    id: d.id,
    title: d.title,
    subtitle: d.subtitle,
    paragraphs: d.paragraphs.map((p) => buildParagraph(p, now)),
  }))
}

/** 选中文字时的读音建议词库（从示例标注里汇总的常用人名读音） */
export const READING_HINTS: Record<string, string> = {
  林黛玉: 'Lín Dàiyù',
  贾宝玉: 'Jiǎ Bǎoyù',
  薛宝钗: 'Xuē Bǎochāi',
  王熙凤: 'Wáng Xīfèng',
  张磊: 'Zhāng Lěi',
  爱丽丝: 'Àilìsī',
  李奥: 'Lǐ Ào',
  克洛艾: 'Kèluò Ài',
  佐伊: 'Zuǒ Yī',
  解大娘: 'Xiè Dàniáng',
  单掌柜: 'Shàn Zhǎngguì',
  仇管家: 'Qiú Guǎnjiā',
  尉迟: 'Yùchí',
  乐乐: 'Lèle',
  Alice: 'ˈælɪs',
  Leo: 'ˈliːoʊ',
  Chloé: 'Kloˈe',
  Zoë: 'ˈzoʊi',
}
