// 示例讲义与虚构书目。
// 正文用轻量标记书写：⟦r1⟧ 表示此处引用 r1；⟦r5,r6⟧ 表示同一处引用两条。
// 解析后得到带稳定 id 的段落节点树；所有演示状态都从这里克隆生成。

import type { CiteGroup, DocState, Paragraph, RefEntry, Section, Segment } from '../types';

export const SEED_REFS: RefEntry[] = [
  {
    id: 'r1',
    title: '讲义排版小史',
    author: '周砚秋',
    publisher: '青梧书局',
    year: '2015',
    edition: '第1版',
    isbn: '978-7-5680-1102-3',
    note: '第四章讨论章节挪动后编号错位的历史案例。',
  },
  {
    id: 'r2',
    title: '编号的艺术：从手稿到讲义',
    author: '陈默',
    publisher: '灯塔出版社',
    year: '2021',
    edition: '第1版',
    isbn: '978-7-5500-2217-3',
    note: '首次出现顺序编号规则的主要依据。',
  },
  {
    id: 'r5',
    title: '引文规范二十讲',
    author: '顾行文',
    publisher: '知行社',
    year: '2019',
    edition: '第1版',
    isbn: '978-7-5191-0845-6',
  },
  {
    id: 'r6',
    title: '连续与离散：页码学入门',
    author: '方既白',
    publisher: '灯塔出版社',
    year: '2020',
    edition: '第1版',
    isbn: '978-7-5500-1903-4',
    note: '连号合并为范围的排版依据。',
  },
  {
    id: 'r3',
    title: '认知心理学讲义',
    author: '林晚晴',
    publisher: '青梧书局',
    year: '2018',
    edition: '第2版',
    isbn: '978-7-5680-0931-7',
    note: '同名书的旧版，与 r4 书名完全相同、版次不同。',
  },
  {
    id: 'r4',
    title: '认知心理学讲义',
    author: '林晚晴',
    publisher: '青梧书局',
    year: '2022',
    edition: '第3版（修订版）',
    isbn: '978-7-5680-4471-0',
    note: '同名书的新版，增补编号与交叉引用一章。',
  },
  {
    id: 'r7',
    title: '编辑的分寸：校样上的判断',
    author: '苏蘅',
    publisher: '南天书局',
    year: '2017',
    edition: '第2版',
    isbn: '978-7-5447-6620-8',
  },
  {
    // 与 r2 书目字段完全一致的重复录入条目：用于“合并两条同一版重复书目”演示。
    id: 'r2d',
    title: '编号的艺术：从手稿到讲义',
    author: '陈默',
    publisher: '灯塔出版社',
    year: '2021',
    edition: '第1版',
    isbn: '978-7-5500-2217-3',
    note: '重复录入条目，与 r2 是同一版；合并前应核对受影响引用。',
  },
  {
    id: 'r8',
    title: '文档分发实务：章节导出与版本管理',
    author: '何舟',
    publisher: '北辰出版',
    year: '2023',
    edition: '第1版',
    isbn: '978-7-5133-5560-2',
    note: '节选导出与独立编号的参考。',
  },
];

/** 已从书目表删除、但正文仍有引用的资料（断链样例）。 */
export const SEED_DELETED_REFS: RefEntry[] = [
  {
    id: 'r-ghost',
    title: '油印时代的讲义：一九八〇年代课堂资料考',
    author: '孟拾',
    publisher: '青梧书局',
    year: '1998',
    edition: '第1版（油印本）',
    isbn: '—',
    note: '示例：书目整理时该资料被删除，正文引用残留。',
  },
];

interface SeedParagraph {
  text: string;
}
interface SeedSection {
  id: string;
  title: string;
  paragraphs: SeedParagraph[];
}

const SEED_SECTION_TEMPLATE: SeedSection[] = [
  {
    id: 's1',
    title: '第一节　挪章节之后，编号为什么会乱',
    paragraphs: [
      {
        text: '讲义在编排阶段总要反复挪动章节。章节顺序一变，按“第一次出现”排定的参考编号就会整体错位，可正文里残留的旧数字并不会自己更新⟦r1⟧。',
      },
      {
        text: '《编号的艺术》把这件事讲得很直白：编号是引用顺序的产物，不是资料身上固定的门牌⟦r2⟧。',
      },
      {
        text: '同一条资料在全文里出现多少次，都只占同一个号。比如前面提到的排版史资料，在这一节后面还会再被引用一次⟦r1⟧。',
      },
    ],
  },
  {
    id: 's2',
    title: '第二节　首次出现、同号复用与范围合并',
    paragraphs: [
      {
        text: '校对时先按章节当前的顺序通读，给每条资料在它第一次被引用的位置分配号码。同一处如果同时引用多条资料，就把它们的号码放进同一组括号⟦r5,r6⟧。',
      },
      {
        text: '只有彼此连续的号码才允许合并成范围，例如 3、4 连号可以写成 3-4；像⟦r1,r6⟧这样的 1 和 4，中间隔着别的资料，就只能写成“1,4”，不能硬并成范围。',
      },
      {
        text: '范围写法只是排版上的压缩，并不会改变每条资料各自的编号；单独再次引用《连续与离散》时，仍然用它自己的号⟦r6⟧。',
      },
    ],
  },
  {
    id: 's3',
    title: '第三节　同名的书，不同的版次',
    paragraphs: [
      {
        text: '书目里最容易混淆的是书名完全相同、版次却不同的资料。比如《认知心理学讲义》同时有 2018 年的第 2 版和 2022 年的第 3 版⟦r3,r4⟧。',
      },
      {
        text: '两条记录的书名、作者、出版社都一样，区别只在版次和年份；校对时必须把版次保留在末尾资料表里，正文标记的提示里也要能看到版次⟦r3⟧。',
      },
      {
        text: '第 3 版修订了编号与交叉引用一章，和《编辑的分寸》里关于校样的讨论正好互相参照⟦r4,r7⟧。',
      },
    ],
  },
  {
    id: 's4',
    title: '第四节　重复书目、断链引用与节选导出',
    paragraphs: [
      {
        text: '书目录入时，同一条书有时会被重复建两次。下面这条《编号的艺术》第 1 版，与第一节出现的第 2 号资料是同一版的重复记录⟦r2d⟧。',
      },
      {
        text: '处理重复条目不能直接删：要先看清哪些引用会受影响，确认是同一版之后再合并；像这一处同时引了重复的两条⟦r2d,r2⟧，合并后它们会归到同一个号。',
      },
      {
        text: '还有一种常见情况：资料已经从末尾书目里删掉，正文里的引用却留了下来，例如这本油印本讲义⟦r-ghost⟧。这类断链引用要单独标红提示，其余资料的编号照常预览。',
      },
      {
        text: '最后是节选导出：只勾选需要的章节，导出的独立讲义会按选中的章节重新编号、重排末尾书目；主稿上的显示编号不受影响，同时还要能看出哪些资料没有被选进来⟦r8⟧。',
      },
    ],
  },
];

const CITE_MARKER_RE = /⟦([^⟧]+)⟧/g;

/** 把带 ⟦id,id⟧ 标记的段落文本解析为节点段。id 在种子内稳定且唯一。 */
export function parseParagraph(seed: SeedParagraph, sectionId: string, paraIndex: number): Paragraph {
  const segments: Segment[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let groupIndex = 0;

  CITE_MARKER_RE.lastIndex = 0;
  while ((match = CITE_MARKER_RE.exec(seed.text)) !== null) {
    if (match.index > last) {
      segments.push({
        kind: 'text',
        id: `${sectionId}-p${paraIndex}-t${segments.length}`,
        text: seed.text.slice(last, match.index),
      });
    }
    const refIds = match[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const group: CiteGroup = {
      kind: 'cite',
      id: `${sectionId}-p${paraIndex}-g${groupIndex}`,
      items: refIds.map((refId, itemIndex) => ({
        id: `${sectionId}-p${paraIndex}-g${groupIndex}-i${itemIndex}`,
        refId,
      })),
    };
    segments.push(group);
    groupIndex += 1;
    last = CITE_MARKER_RE.lastIndex;
  }
  if (last < seed.text.length) {
    segments.push({
      kind: 'text',
      id: `${sectionId}-p${paraIndex}-t${segments.length}`,
      text: seed.text.slice(last),
    });
  }
  return { id: `${sectionId}-p${paraIndex}`, segments };
}

export function buildSeedSections(): Section[] {
  return SEED_SECTION_TEMPLATE.map((s) => ({
    id: s.id,
    title: s.title,
    hidden: false,
    paragraphs: s.paragraphs.map((p, i) => parseParagraph(p, s.id, i)),
  }));
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 每次加载 / 重置都得到一份全新的初始状态。 */
export function createInitialState(): DocState {
  return {
    sections: buildSeedSections(),
    refs: clone(SEED_REFS),
    deletedRefs: clone(SEED_DELETED_REFS),
    merges: [],
    seq: 0,
  };
}

/** 供基线编号使用的不可变初始文档（模块级单例，只读）。 */
export const INITIAL_SECTIONS: Section[] = buildSeedSections();
export const INITIAL_REFS: RefEntry[] = SEED_REFS;
export const INITIAL_DELETED_REFS: RefEntry[] = SEED_DELETED_REFS;

/** 取一段落的纯文本（用于移动目标下拉等紧凑展示）。 */
export function paragraphPlainText(paragraph: Paragraph): string {
  return paragraph.segments
    .map((seg) => (seg.kind === 'text' ? seg.text : seg.items.map((i) => `⟦${i.refId}⟧`).join(',')))
    .join('');
}
