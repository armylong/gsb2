import type { Sample, BlockData, Segment, ColumnId, TypoSettings } from './types';

// 系统字体栈由 CSS 统一提供；样文全部为中文课程页语境。

const S = (t: string): Segment => ({ t, s: 'normal' });
const SM = (t: string): Segment => ({ t, s: 'small' });
const SUP = (t: string): Segment => ({ t, s: 'sup' });

function img(id: string, label: string, height: number, hue: number): BlockData {
  return { id, kind: 'image', image: { label, height, hue } };
}

/** 默认样稿：还原用户描述的现场——左栏新增了说明小字，右栏标题未变，正文节奏慢慢错开 */
const courseDrift: Sample = {
  id: 'course-drift',
  name: '课页实况 · 左栏加了说明小字',
  desc: '左栏标题下新增一段说明小字，把正文起点顶离网格；左栏正文行距倍率也略大，越往下错位越明显。',
  mode: 'screen',
  grid: { pitch: 8, origin: 4 },
  columns: {
    left: {
      originShift: 0,
      typo: { bodySize: 15, lineHeight: 1.65, paraGap: 16 },
      blocks: [
        { id: 'L-kicker', kind: 'kicker', text: '课程页面 · 第三章' },
        {
          id: 'L-title',
          kind: 'title',
          text: '文字基线与双栏校样：从一节课的排版说起',
        },
        {
          id: 'L-note',
          kind: 'note',
          segments: [
            SM('说明：本栏于本周补充了学习目标与阅读提示小字，共两行；新增内容只应改变本栏，不应影响右栏标题与既有正文。'),
          ],
        },
        {
          id: 'L-body-1',
          kind: 'body',
          segments: [
            S('基线网格是一套看不见的水平节奏。把每一行文字的基线都落在等距网格线上，两栏并排阅读时，视线就不会在栏间反复跳动。'),
            SUP('1'),
            S(' 本节先看左栏：说明小字插入之后，第一段正文的首基线已经离开网格，随后每行按 24.75px 的实际行距推进，偏移逐行累积。'),
          ],
        },
        {
          id: 'L-body-2',
          kind: 'body',
          segments: [
            S('校对时不要拿段落框的顶边充当每一行的位置。段落框里有段前空白、半行距和字体自身的上下留白，框顶到第一行基线之间的距离随字号、行高和字体变化。'),
            SM('（小字提示：偏移超过 0.75px 即应在检查表中标记。）'),
            S(' 正确做法是逐行读取真实基线，再与最近网格线求差。'),
          ],
        },
        img('L-image', '占位图 · 课堂板书示意 16:9', 148, 226),
        { id: 'L-caption', kind: 'caption', text: '图 1　左栏：说明小字、正文与占位图的实际排列（占位）' },
        {
          id: 'L-body-3',
          kind: 'body',
          text: '往下看，图片与图注又插入了新的空白。每一次块间间距若不是网格间距的整数倍，都会让后续行重新积累偏移。使用右侧的试排功能，可以在不绝对定位任何一行的前提下，把这些空白补回到网格节奏里。',
        },
      ],
    },
    right: {
      originShift: 0,
      typo: { bodySize: 15, lineHeight: 1.6, paraGap: 14 },
      blocks: [
        { id: 'R-kicker', kind: 'kicker', text: '课程页面 · 第三章' },
        {
          id: 'R-title',
          kind: 'title',
          text: '文字基线与双栏校样：从一节课的排版说起',
        },
        { id: 'R-note', kind: 'note', text: '课程讲义 · 2026 秋季学期 · 第 07 讲' },
        {
          id: 'R-body-1',
          kind: 'body',
          segments: [
            S('基线网格是一套看不见的水平节奏。把每一行文字的基线都落在等距网格线上，两栏并排阅读时，视线就不会在栏间反复跳动。'),
            SUP('1'),
            S(' 右栏保持原来的字号与行高，正文按 24px 行距排列，恰好是 8px 网格的三倍。'),
          ],
        },
        {
          id: 'R-body-2',
          kind: 'body',
          segments: [
            S('校对时不要拿段落框的顶边充当每一行的位置。段落框里有段前空白、半行距和字体自身的上下留白，框顶到第一行基线之间的距离随字号、行高和字体变化。'),
            S(' 逐行测量基线并与网格求差，才能定位真正脱节的那一行。'),
          ],
        },
        img('R-image', '占位图 · 课堂板书示意 16:9', 148, 196),
        { id: 'R-caption', kind: 'caption', text: '图 1　右栏：未改动的标题、正文与占位图（占位）' },
        {
          id: 'R-body-3',
          kind: 'body',
          text: '对照左栏可以看到：两边标题文字完全相同、起点也一致，但左栏多出的说明小字与略大的行距，使正文行在向下阅读时逐步错开。调整左栏参数或对左栏执行整栏试排，即可把节奏重新对齐。',
        },
      ],
    },
  },
};

/** 长标题：窄栏（尤其打印宽度）下标题折成三行，验证标记跟随真实行 */
const longTitle: Sample = {
  id: 'long-title',
  name: '长标题 · 多次折行压力稿',
  desc: '两栏都是超长标题，打印宽度下折成三行；用于验证换行重算后标记仍挂在实际文本行上，且原段落可按 id 找回。',
  mode: 'print',
  grid: { pitch: 8, origin: 4 },
  columns: {
    left: {
      typo: { titleSize: 20, bodySize: 14, lineHeight: 1.65, paraGap: 12 },
      blocks: [
        { id: 'L-kicker', kind: 'kicker', text: '教研专题 · 排版规范' },
        {
          id: 'L-title',
          kind: 'title',
          text: '关于在混合式课程页面中建立可复现的文字基线网格、双栏对照校样与偏移检查表流程的若干实践建议（修订第三版）',
        },
        { id: 'L-note', kind: 'note', text: '长标题样稿 · 标题允许折行，行高随标题字号独立设置。' },
        {
          id: 'L-body-1',
          kind: 'body',
          text: '标题折行之后，每一行都是独立的基线测量对象。选中标题中的任意一行， inspector 会显示它相对网格的偏移；改变栏宽触发重折行后，选择锚点按字符偏移重新解析到新行。',
        },
        {
          id: 'L-body-2',
          kind: 'body',
          segments: [
            S('若标题中混有'),
            SM('小字版本号'),
            S('或'),
            SUP('※'),
            S(' 这样的突起符号，试排时会按真实行框计算所需行距，不会用绝对定位把行压到相邻内容上。'),
          ],
        },
        img('L-image', '占位图 · 长标题排版示意', 120, 210),
      ],
    },
    right: {
      typo: { titleSize: 20, bodySize: 14, lineHeight: 1.6, paraGap: 12 },
      blocks: [
        { id: 'R-kicker', kind: 'kicker', text: '教研专题 · 排版规范' },
        {
          id: 'R-title',
          kind: 'title',
          text: 'How to Build a Reproducible Baseline Grid and Two-Column Proofing Workflow for Mixed-Mode Course Pages: A Practical Revision (Third Edition)',
        },
        { id: 'R-note', kind: 'note', text: 'English long title · system font stack, wraps differently from CJK.' },
        {
          id: 'R-body-1',
          kind: 'body',
          text: 'Long titles wrap into several lines. Every marker is anchored to a measured baseline rather than a paragraph box, so reflow keeps the marks on the actual lines.',
        },
        {
          id: 'R-body-2',
          kind: 'body',
          text: 'Use the comparison panel to find the first line that drifts after a font-size or line-height change, then export the baseline offset checklist for the record.',
        },
        img('R-image', 'Placeholder · long title layout', 120, 170),
      ],
    },
  },
};

/** 内容不足一行：短段落、单行块，验证 n=1 时的试排与检查表 */
const oneLine: Sample = {
  id: 'one-line',
  name: '内容不足一行 · 稀疏稿',
  desc: '大量块只有半行或一行文字。验证单行段落的试排留白计算、CSV 行记录与选择锚点。',
  mode: 'screen',
  grid: { pitch: 8, origin: 8 },
  columns: {
    left: {
      typo: { bodySize: 15, lineHeight: 1.6, paraGap: 18 },
      blocks: [
        { id: 'L-kicker', kind: 'kicker', text: '随堂便签' },
        { id: 'L-title', kind: 'title', text: '本节只有一句话' },
        { id: 'L-note', kind: 'note', text: '说明小字也只有短短一行。' },
        { id: 'L-body-1', kind: 'body', text: '正文不足一行。' },
        { id: 'L-body-2', kind: 'body', segments: [S('带符号的单行：'), SUP('†'), S(' 脚注。')] },
        img('L-image', '占位图 · 小图', 96, 240),
        { id: 'L-caption', kind: 'caption', text: '图 1　占位' },
        { id: 'L-body-3', kind: 'body', text: '最后一句。' },
      ],
    },
    right: {
      typo: { bodySize: 15, lineHeight: 1.6, paraGap: 18 },
      blocks: [
        { id: 'R-kicker', kind: 'kicker', text: '随堂便签' },
        { id: 'R-title', kind: 'title', text: 'A single short line' },
        { id: 'R-note', kind: 'note', text: 'One-line caption note.' },
        { id: 'R-body-1', kind: 'body', text: 'Short body.' },
        { id: 'R-body-2', kind: 'body', text: 'Another line.' },
        img('R-image', 'Placeholder · small', 96, 150),
        { id: 'R-caption', kind: 'caption', text: 'Fig. 1 placeholder' },
      ],
    },
  },
};

/** 两栏起点不同：左栏网格整体平移 + 顶部多一个眉题块 */
const differentOrigin: Sample = {
  id: 'different-origin',
  name: '两栏起点不同 · 错起点稿',
  desc: '左栏网格起点相对右栏平移 12px，且左栏顶部多一个眉题块。验证按栏独立的起点微调与整栏试排。',
  mode: 'screen',
  grid: { pitch: 8, origin: 8 },
  columns: {
    left: {
      originShift: 12,
      typo: { bodySize: 15, lineHeight: 1.6, paraGap: 14 },
      blocks: [
        { id: 'L-kicker', kind: 'kicker', text: '左栏 · 改版后的新眉题' },
        { id: 'L-title', kind: 'title', text: '两栏起点不同的校样' },
        { id: 'L-note', kind: 'note', text: '本栏网格起点已下移 12px，顶部还多一个眉题块。' },
        {
          id: 'L-body-1',
          kind: 'body',
          text: '即使标题文字相同，两栏的第一条基线也不在同一网格相位上。检查表会分别记录每栏相对自己网格的偏移。',
        },
        {
          id: 'L-body-2',
          kind: 'body',
          text: '对左栏执行整栏试排时，引擎按左栏自己的网格相位补白，不会套用右栏的起点。',
        },
        img('L-image', '占位图 · 起点差异示意', 132, 250),
      ],
    },
    right: {
      originShift: 0,
      typo: { bodySize: 15, lineHeight: 1.6, paraGap: 14 },
      blocks: [
        { id: 'R-title', kind: 'title', text: '两栏起点不同的校样' },
        { id: 'R-note', kind: 'note', text: '右栏保持全局起点，作为对照。' },
        {
          id: 'R-body-1',
          kind: 'body',
          text: '右栏没有眉题，标题直接从纸顶附近开始，网格相位与左栏相差 12px。',
        },
        {
          id: 'R-body-2',
          kind: 'body',
          text: '可以锁住右栏，只对左栏调整起点、字号或执行试排。',
        },
        img('R-image', 'Placeholder · origin reference', 132, 180),
      ],
    },
  },
};

/** 小字与突起符号压力稿：专门检验试排不会让特殊行覆盖相邻内容 */
const marksStress: Sample = {
  id: 'marks-stress',
  name: '小字与突起符号 · 防覆盖压力稿',
  desc: '密集混入行内小字、上标脚注、† ※ 等突起符号与不同字号片段；试排行距按真实行框放大，并有覆盖审计。',
  mode: 'print',
  grid: { pitch: 8, origin: 6 },
  columns: {
    left: {
      typo: { bodySize: 14, lineHeight: 1.55, paraGap: 12, noteSize: 11 },
      blocks: [
        { id: 'L-kicker', kind: 'kicker', text: '边界情况 · 混排' },
        { id: 'L-title', kind: 'title', text: '带小字与突起符号的段落如何安全对齐网格' },
        {
          id: 'L-note',
          kind: 'note',
          segments: [SM('说明：本行全部为 11px 小字，') , SM('行高较紧，用于观察小字行与网格的关系。')],
        },
        {
          id: 'L-body-1',
          kind: 'body',
          segments: [
            S('普通正文里穿插'),
            SM('行内小字注释（9px）'),
            S('、脚注上标'),
            SUP('1'),
            S('、剑号'),
            SUP('†'),
            S(' 与参考标记'),
            SUP('※'),
            S('。这些符号的墨迹会超出主字体文本框，但浏览器仍按同一行框排版。'),
          ],
        },
        {
          id: 'L-body-2',
          kind: 'body',
          segments: [
            S('试排时若某行的真实基线间距大于选定网格倍数，引擎会自动把行距提升到下一个网格倍数，'),
            SM('而不是压缩行高或使用绝对定位'),
            S('，因此突起符号不会盖到下一行。'),
            SUP('2'),
          ],
        },
        {
          id: 'L-body-3',
          kind: 'body',
          text: '第三段保持普通文本，用来对照审计结果：每个相邻行的墨迹框与块框都应互不重叠。',
        },
        img('L-image', '占位图 · 混排审计', 110, 280),
        { id: 'L-caption', kind: 'caption', text: '图 1　混排与突起符号（占位图）' },
      ],
    },
    right: {
      typo: { bodySize: 14, lineHeight: 1.55, paraGap: 12, noteSize: 11 },
      blocks: [
        { id: 'R-kicker', kind: 'kicker', text: 'Edge cases · inline marks' },
        { id: 'R-title', kind: 'title', text: 'Small text and raised marks must never overlap neighbours' },
        {
          id: 'R-note',
          kind: 'note',
          segments: [SM('Note: dense inline small type, superscript refs and dagger marks.')],
        },
        {
          id: 'R-body-1',
          kind: 'body',
          segments: [
            S('Body text with '),
            SM('tiny inline notes'),
            S(', superscript refs'),
            SUP('1'),
            S(', daggers'),
            SUP('†'),
            S(' and reference marks'),
            SUP('※'),
            S(' share one line box. Measurement uses real baselines.'),
          ],
        },
        {
          id: 'R-body-2',
          kind: 'body',
          segments: [
            S('Snap alignment only adds flow spacing (line-height multiples and padding). '),
            SM('No line is ever absolutely positioned'),
            S(', so raised glyphs cannot cover other content.'),
            SUP('2'),
          ],
        },
        img('R-image', 'Placeholder · overlap audit', 110, 200),
        { id: 'R-caption', kind: 'caption', text: 'Fig. 1 mixed marks (placeholder)' },
      ],
    },
  },
};

export const SAMPLES: Sample[] = [courseDrift, longTitle, oneLine, differentOrigin, marksStress];

export function getSample(id: string): Sample {
  return SAMPLES.find((s) => s.id === id) ?? courseDrift;
}

/** 把样稿某栏的初始排版参数合并成完整 TypoSettings */
export function initialTypo(sample: Sample, col: ColumnId, defaults: TypoSettings): TypoSettings {
  return { ...defaults, ...(sample.columns[col].typo ?? {}) };
}
