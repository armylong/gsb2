import type { ClipDef, Token } from './types'

/**
 * 用文本块自动生成一条确定性的假时间轴：
 * 每个块是一个高亮单元（词语页=单字，例句页=词/短语），
 * 时长随字数变化，音高取五声音阶，听起来是一段有起伏的「小样音」。
 * 不依赖任何外部音频文件。
 */
function buildTokens(
  chunks: Array<{ text: string; pitch?: number }>,
  opts: { charSeconds?: number; basePitch?: number } = {}
): Token[] {
  const charSeconds = opts.charSeconds ?? 0.17
  const base = opts.basePitch ?? 523.25 // C5
  // 宫调式五声音阶（C D E G A），按块序号走动，避免单调
  const scale = [0, 2, 4, 7, 9, 12, 9, 7, 4, 2]
  const tokens: Token[] = []
  let cursor = 0
  chunks.forEach((chunk, i) => {
    const charCount = [...chunk.text].length
    const duration = Math.max(0.22, charCount * charSeconds + 0.12)
    const semis = scale[i % scale.length]
    const pitch = chunk.pitch ?? base * Math.pow(2, semis / 12)
    tokens.push({ text: chunk.text, start: Number(cursor.toFixed(3)), duration: Number(duration.toFixed(3)), pitch: Math.round(pitch) })
    cursor += duration + 0.06 // 块间小间隙
  })
  return tokens
}

/** 样音总时长 = 最后一个 token 的结束时刻 */
export function clipDuration(def: ClipDef): number {
  const last = def.tokens[def.tokens.length - 1]
  return last ? Number((last.start + last.duration).toFixed(3)) : 0
}

/* ------------------------------------------------------------------ */
/* 词语课：多条词语读音（含两条慢准备、一条恒失败的坏样音）              */
/* ------------------------------------------------------------------ */

export const WORD_CLIPS: ClipDef[] = [
  {
    id: 'word-apple',
    kind: 'word',
    source: 'words',
    title: '词语 · 苹果',
    ariaName: '词语「苹果」的读音',
    text: '苹果',
    pinyin: 'píng guǒ',
    note: '名词，一种常见水果。例句：我每天吃一个苹果。',
    prepareMs: 260,
    tokens: buildTokens([{ text: '苹' }, { text: '果' }], { basePitch: 587.33 })
  },
  {
    id: 'word-morning',
    kind: 'word',
    source: 'words',
    title: '词语 · 早晨',
    ariaName: '词语「早晨」的读音',
    text: '早晨',
    pinyin: 'zǎo chen',
    note: '名词，指日出前后的一段时间。注意「晨」在口语中常读轻声。',
    prepareMs: 1800, // 慢准备样本 A
    tokens: buildTokens([{ text: '早' }, { text: '晨' }], { basePitch: 523.25 })
  },
  {
    id: 'word-library',
    kind: 'word',
    source: 'words',
    title: '词语 · 图书馆',
    ariaName: '词语「图书馆」的读音',
    text: '图书馆',
    pinyin: 'tú shū guǎn',
    note: '名词，收藏图书并供人借阅、阅读的场所。三个音节，重音在「书」。',
    prepareMs: 3200, // 最慢的准备样本 B：连点三条时它最晚到
    tokens: buildTokens([{ text: '图' }, { text: '书' }, { text: '馆' }], { basePitch: 493.88 })
  },
  {
    id: 'word-delicious',
    kind: 'word',
    source: 'words',
    title: '词语 · 美味',
    ariaName: '词语「美味」的读音',
    text: '美味',
    pinyin: 'měi wèi',
    note: '形容词，味道很好。例句：妈妈做的菜很美味。',
    prepareMs: 420, // 快样本 C：连点三条时它会先响
    tokens: buildTokens([{ text: '美' }, { text: '味' }], { basePitch: 659.25 })
  },
  {
    id: 'word-weather',
    kind: 'word',
    source: 'words',
    title: '词语 · 天气',
    ariaName: '词语「天气」的读音',
    text: '天气',
    pinyin: 'tiān qì',
    note: '名词，一定区域内大气的状况，如晴、雨、冷、热。',
    prepareMs: 1100,
    tokens: buildTokens([{ text: '天' }, { text: '气' }], { basePitch: 554.37 })
  },
  {
    id: 'word-courage',
    kind: 'word',
    source: 'words',
    title: '词语 · 勇气',
    ariaName: '词语「勇气」的读音',
    text: '勇气',
    pinyin: 'yǒng qì',
    note: '名词，敢做困难或危险事情的品质。例句：他鼓起勇气走上讲台。',
    prepareMs: 650,
    tokens: buildTokens([{ text: '勇' }, { text: '气' }], { basePitch: 440 })
  },
  {
    id: 'word-broken',
    kind: 'word',
    source: 'words',
    title: '词语 · 尴尬（损坏样音）',
    ariaName: '词语「尴尬」的读音（该样音损坏）',
    text: '尴尬',
    pinyin: 'gān gà',
    note: '形容词，处境为难、不自然。这条样音在假时间表里被标记为「读不出」，可用来练习失败重试与改听其他条目。',
    prepareMs: 800,
    fail: true,
    failMessage: '样音数据缺失或已损坏，无法读取（模拟 404 / 解码失败）',
    tokens: buildTokens([{ text: '尴' }, { text: '尬' }], { basePitch: 392 })
  }
]

/* ------------------------------------------------------------------ */
/* 例句课：两个例句组，每组含若干可分别试听、也可从头连读的段落          */
/* ------------------------------------------------------------------ */

export interface SentenceGroupDef {
  id: string
  title: string
  scene: string
  segmentIds: string[]
}

export const SENTENCE_GROUPS: SentenceGroupDef[] = [
  {
    id: 'sg-morning',
    title: '周末的早晨',
    scene: '日常生活 · 时间与动作',
    segmentIds: ['seg-m1', 'seg-m2', 'seg-m3']
  },
  {
    id: 'sg-library',
    title: '在图书馆',
    scene: '校园生活 · 场所与行为',
    segmentIds: ['seg-l1', 'seg-l2']
  }
]

export const SENTENCE_CLIPS: ClipDef[] = [
  {
    id: 'seg-m1',
    kind: 'segment',
    source: 'sentences',
    groupTitle: '周末的早晨',
    title: '例句《周末的早晨》第 1 段',
    ariaName: '例句「周末的早晨」第 1 段「早上，我六点半起床。」',
    text: '早上，我六点半起床。',
    note: '朗读时注意时间词「六点半」的完整读法，句末「起床」稍作收束。',
    prepareMs: 480,
    tokens: buildTokens(
      [
        { text: '早上，' },
        { text: '我' },
        { text: '六点半' },
        { text: '起床。' }
      ],
      { charSeconds: 0.16, basePitch: 523.25 }
    )
  },
  {
    id: 'seg-m2',
    kind: 'segment',
    source: 'sentences',
    groupTitle: '周末的早晨',
    title: '例句《周末的早晨》第 2 段',
    ariaName: '例句「周末的早晨」第 2 段「我先喝一杯温水，再去公园散步。」',
    text: '我先喝一杯温水，再去公园散步。',
    note: '「先……再……」表示先后顺序，两个动作块之间可以有轻微停顿。',
    prepareMs: 950,
    tokens: buildTokens(
      [
        { text: '我先' },
        { text: '喝一杯' },
        { text: '温水，' },
        { text: '再去' },
        { text: '公园' },
        { text: '散步。' }
      ],
      { charSeconds: 0.15, basePitch: 587.33 }
    )
  },
  {
    id: 'seg-m3',
    kind: 'segment',
    source: 'sentences',
    groupTitle: '周末的早晨',
    title: '例句《周末的早晨》第 3 段',
    ariaName: '例句「周末的早晨」第 3 段「回家以后，我和家人一起吃早饭。」',
    text: '回家以后，我和家人一起吃早饭。',
    note: '长句注意「回家以后」的停顿与「一起」的连读语气。',
    prepareMs: 420,
    tokens: buildTokens(
      [
        { text: '回家以后，' },
        { text: '我和家人' },
        { text: '一起' },
        { text: '吃早饭。' }
      ],
      { charSeconds: 0.15, basePitch: 659.25 }
    )
  },
  {
    id: 'seg-l1',
    kind: 'segment',
    source: 'sentences',
    groupTitle: '在图书馆',
    title: '例句《在图书馆》第 1 段（慢准备）',
    ariaName: '例句「在图书馆」第 1 段「图书馆里很安静，大家都在认真看书。」',
    text: '图书馆里很安静，大家都在认真看书。',
    note: '这一段的样音准备得较慢（约 2 秒），可观察等待期间的状态与切换行为。',
    prepareMs: 2000,
    tokens: buildTokens(
      [
        { text: '图书馆里' },
        { text: '很安静，' },
        { text: '大家' },
        { text: '都在' },
        { text: '认真' },
        { text: '看书。' }
      ],
      { charSeconds: 0.15, basePitch: 493.88 }
    )
  },
  {
    id: 'seg-l2',
    kind: 'segment',
    source: 'sentences',
    groupTitle: '在图书馆',
    title: '例句《在图书馆》第 2 段',
    ariaName: '例句「在图书馆」第 2 段「我借了两本关于中国历史的书。」',
    text: '我借了两本关于中国历史的书。',
    note: '「两本关于……的书」是多层定语，朗读时在「关于」前轻顿。',
    prepareMs: 620,
    tokens: buildTokens(
      [
        { text: '我借了' },
        { text: '两本' },
        { text: '关于' },
        { text: '中国历史' },
        { text: '的书。' }
      ],
      { charSeconds: 0.15, basePitch: 554.37 }
    )
  }
]

/* ------------------------------------------------------------------ */
/* 本地演练：固定三段，第二段首次读取必失败，队列应跳过它继续第三段       */
/* ------------------------------------------------------------------ */

export const DRILL_LABEL = '本地演练 · 三段顺序听力'

export const DRILL_CLIPS: ClipDef[] = [
  {
    id: 'drill-1',
    kind: 'segment',
    source: 'drill',
    groupTitle: '本地演练',
    title: '演练第 1 段 · 走进教室',
    ariaName: '本地演练第 1 段「上课铃响了，同学们安静地走进教室。」',
    text: '上课铃响了，同学们安静地走进教室。',
    note: '演练第 1 段，准备快、可正常播放。',
    prepareMs: 320,
    tokens: buildTokens(
      [
        { text: '上课铃响了，' },
        { text: '同学们' },
        { text: '安静地' },
        { text: '走进' },
        { text: '教室。' }
      ],
      { charSeconds: 0.15, basePitch: 523.25 }
    )
  },
  {
    id: 'drill-2',
    kind: 'segment',
    source: 'drill',
    groupTitle: '本地演练',
    title: '演练第 2 段 · 朗读课文（首次读取失败）',
    ariaName: '本地演练第 2 段「老师请我站起来，朗读今天的课文。」',
    text: '老师请我站起来，朗读今天的课文。',
    note: '假时间表中这一段的第一次读取一定失败；顺序演练会自动跳过它并继续第 3 段。失败后点本段按钮重试，第二次即可成功。',
    prepareMs: 750,
    failFirstAttempt: true,
    failMessage: '演练样本第 2 段暂时读不出（模拟加载失败），队列已自动继续' ,
    tokens: buildTokens(
      [
        { text: '老师请我' },
        { text: '站起来，' },
        { text: '朗读' },
        { text: '今天的' },
        { text: '课文。' }
      ],
      { charSeconds: 0.15, basePitch: 587.33 }
    )
  },
  {
    id: 'drill-3',
    kind: 'segment',
    source: 'drill',
    groupTitle: '本地演练',
    title: '演练第 3 段 · 下课以后',
    ariaName: '本地演练第 3 段「下课以后，我和同学一起去操场打球。」',
    text: '下课以后，我和同学一起去操场打球。',
    note: '演练第 3 段，即使第 2 段失败，队列也会照常播放到这里。',
    prepareMs: 320,
    tokens: buildTokens(
      [
        { text: '下课以后，' },
        { text: '我和同学' },
        { text: '一起' },
        { text: '去操场' },
        { text: '打球。' }
      ],
      { charSeconds: 0.15, basePitch: 659.25 }
    )
  }
]

/** 全部样音索引 */
export const ALL_CLIPS: ClipDef[] = [...WORD_CLIPS, ...SENTENCE_CLIPS, ...DRILL_CLIPS]

const CLIP_MAP = new Map<string, ClipDef>(ALL_CLIPS.map((c) => [c.id, c]))

export function getClipDef(id: string): ClipDef {
  const def = CLIP_MAP.get(id)
  if (!def) throw new Error(`未知样音 id: ${id}`)
  return def
}

/** 词语课列表顺序（键盘切换用） */
export const WORD_IDS = WORD_CLIPS.map((c) => c.id)
/** 例句课全部段落顺序（按组、按段） */
export const SENTENCE_IDS = SENTENCE_GROUPS.flatMap((g) => g.segmentIds)
export const DRILL_IDS = DRILL_CLIPS.map((c) => c.id)
