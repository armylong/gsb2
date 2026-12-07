// 虚构样稿数据：所有人物与情节均为写作课虚构，仅用于关系校对演示。

export type ManuscriptId = 'A' | 'B';

export interface Manuscript {
  id: ManuscriptId;
  title: string;
}

export interface PersonRecord {
  id: string;
  manuscriptId: ManuscriptId;
  name: string;
  aliases: string[];
  /** 稿中未具名、为补全关系而设的占位人物 */
  unnamed?: boolean;
}

export type RelType = 'parent' | 'partner';

export interface Claim {
  id: string;
  manuscriptId: ManuscriptId;
  sentenceId: string;
  type: RelType;
  /** parent: subject 是 object 的长辈；partner: 两者互为伴侣 */
  subject: string;
  object: string;
}

export interface Sentence {
  id: string;
  manuscriptId: ManuscriptId;
  text: string;
  claimIds: string[];
  /** 句子的补充说明（如“提供了叫法”“关系未写明”） */
  note?: string;
}

export interface Dispute {
  id: string;
  description: string;
  /** 两条互相矛盾的说法，[0] 来自甲稿，[1] 来自乙稿 */
  claimIds: [string, string];
}

export const manuscripts: Manuscript[] = [
  { id: 'A', title: '甲稿 · 《外婆的口述》' },
  { id: 'B', title: '乙稿 · 《堂表亲的回忆》' },
];

export const records: PersonRecord[] = [
  // 甲稿人物
  { id: 'A:xm', manuscriptId: 'A', name: '林秀英', aliases: [] },
  { id: 'A:gd', manuscriptId: 'A', name: '陈国栋', aliases: [] },
  { id: 'A:xb', manuscriptId: 'A', name: '小宝', aliases: ['小宝（乳名）'] },
  { id: 'A:bo', manuscriptId: 'A', name: '陈伯', aliases: ['陈老先生', '陈建国'] },
  { id: 'A:mei', manuscriptId: 'A', name: '阿梅', aliases: [] },
  { id: 'A:zsf', manuscriptId: 'A', name: '周师傅', aliases: ['周手艺人'] },
  // 乙稿人物
  { id: 'B:na', manuscriptId: 'B', name: '陈念安', aliases: ['念安'] },
  { id: 'B:zw', manuscriptId: 'B', name: '周婉', aliases: [] },
  { id: 'B:zwm', manuscriptId: 'B', name: '周婉的母亲', aliases: [], unnamed: true },
  { id: 'B:gd', manuscriptId: 'B', name: '陈国栋', aliases: [] },
  { id: 'B:xm', manuscriptId: 'B', name: '林秀英', aliases: [] },
  { id: 'B:zy', manuscriptId: 'B', name: '陈志远', aliases: [] },
  { id: 'B:bo', manuscriptId: 'B', name: '陈伯', aliases: [] },
  { id: 'B:jg', manuscriptId: 'B', name: '陈建国', aliases: [] },
  { id: 'B:f', manuscriptId: 'B', name: '陈伯的子女', aliases: [], unnamed: true },
];

export const claims: Claim[] = [
  { id: 'c-a1', manuscriptId: 'A', sentenceId: 'a1', type: 'partner', subject: 'A:xm', object: 'A:gd' },
  { id: 'c-a2', manuscriptId: 'A', sentenceId: 'a2', type: 'parent', subject: 'A:xm', object: 'A:xb' },
  { id: 'c-a3', manuscriptId: 'A', sentenceId: 'a3', type: 'parent', subject: 'A:bo', object: 'A:gd' },
  { id: 'c-a4a', manuscriptId: 'A', sentenceId: 'a4', type: 'parent', subject: 'A:bo', object: 'A:mei' },
  { id: 'c-a4b', manuscriptId: 'A', sentenceId: 'a4', type: 'partner', subject: 'A:mei', object: 'A:zsf' },
  { id: 'c-b1', manuscriptId: 'B', sentenceId: 'b1', type: 'partner', subject: 'B:na', object: 'B:zw' },
  { id: 'c-b2', manuscriptId: 'B', sentenceId: 'b2', type: 'parent', subject: 'B:gd', object: 'B:na' },
  { id: 'c-b3', manuscriptId: 'B', sentenceId: 'b3', type: 'parent', subject: 'B:zwm', object: 'B:zw' },
  { id: 'c-b4', manuscriptId: 'B', sentenceId: 'b4', type: 'partner', subject: 'B:xm', object: 'B:zy' },
  { id: 'c-b5a', manuscriptId: 'B', sentenceId: 'b5', type: 'parent', subject: 'B:bo', object: 'B:f' },
  { id: 'c-b5b', manuscriptId: 'B', sentenceId: 'b5', type: 'parent', subject: 'B:f', object: 'B:jg' },
];

export const sentences: Sentence[] = [
  { id: 'a1', manuscriptId: 'A', text: '林秀英说，她这辈子就嫁了陈国栋一个人。', claimIds: ['c-a1'] },
  { id: 'a2', manuscriptId: 'A', text: '小宝是林秀英一手带大的儿子，乳名就叫小宝。', claimIds: ['c-a2'] },
  { id: 'a3', manuscriptId: 'A', text: '陈国栋的爹还在世，村里人都叫他陈伯。', claimIds: ['c-a3'] },
  { id: 'a4', manuscriptId: 'A', text: '陈伯还有个闺女阿梅，嫁到镇上，夫家是个姓周的手艺人。', claimIds: ['c-a4a', 'c-a4b'] },
  {
    id: 'a5',
    manuscriptId: 'A',
    text: '陈老先生大名陈建国，年轻时当过兵。',
    claimIds: [],
    note: '为「陈伯」补充叫法「陈建国」——与乙稿开杂货铺的陈建国同名，是重名案例。',
  },
  { id: 'b1', manuscriptId: 'B', text: '陈念安去年和周婉办了喜事，小两口住在县城。', claimIds: ['c-b1'] },
  { id: 'b2', manuscriptId: 'B', text: '念安的父亲是陈国栋，逢年过节还回村。', claimIds: ['c-b2'] },
  {
    id: 'b3',
    manuscriptId: 'B',
    text: '周婉的母亲住在镇上，逢集才来，大伙儿都不知道她的名讳。',
    claimIds: ['c-b3'],
    note: '周婉的母亲未具名，以占位人物表示（不完整关系案例）。',
  },
  { id: 'b4', manuscriptId: 'B', text: '林秀英后来的伴儿是陈志远，两人搭伙过日子。', claimIds: ['c-b4'] },
  {
    id: 'b5',
    manuscriptId: 'B',
    text: '陈伯的孙子陈建国在县城开了间杂货铺。',
    claimIds: ['c-b5a', 'c-b5b'],
    note: '「孙子」意味着中间还有一代，稿中未具名，以「陈伯的子女」占位。',
  },
  {
    id: 'b6',
    manuscriptId: 'B',
    text: '念安他娘的事，他不愿多提，这里就不写了。',
    claimIds: [],
    note: '未写明陈念安与母亲的关系（不完整关系案例）。',
  },
];

export const disputes: Dispute[] = [
  {
    id: 'd1',
    description: '林秀英的伴侣是谁',
    claimIds: ['c-a1', 'c-b4'],
  },
];

export function recordName(id: string): string {
  return records.find((r) => r.id === id)?.name ?? id;
}

export function claimById(id: string): Claim {
  const c = claims.find((c) => c.id === id);
  if (!c) throw new Error(`unknown claim ${id}`);
  return c;
}

export function manuTag(id: ManuscriptId): string {
  return id === 'A' ? '甲稿' : '乙稿';
}
