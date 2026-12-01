import type { ColumnDef, ColumnGroupDef, RowRecord } from './types';

/** 三组双层表头: 每组一个列组 + 三个出处子列 */
export const COLUMN_GROUPS: ColumnGroupDef[] = [
  { id: 'g-dun', label: '敦煌系统', accent: '#5b8def' },
  { id: 'g-ji', label: '辑佚系统', accent: '#e0833c' },
  { id: 'g-zhu', label: '注疏系统', accent: '#3aa675' },
];

/**
 * 实际出处列。headword 是独立的冻结词条列, 不在这里。
 * 注意: 后续若在数组中间新增一列, 旧 localStorage 配置仍能读
 * (见 config.ts 的迁移逻辑)。
 */
export const COLUMNS: ColumnDef[] = [
  { id: 'dun-a', groupId: 'g-dun', label: '敦煌 P.2638 卷', shortLabel: 'P.2638', defaultWidth: 200, minWidth: 90 },
  { id: 'dun-b', groupId: 'g-dun', label: '敦煌 S.1441 卷', shortLabel: 'S.1441', defaultWidth: 200, minWidth: 90 },
  { id: 'dun-c', groupId: 'g-dun', label: '敦煌残片缀合本', shortLabel: '残片本', defaultWidth: 200, minWidth: 90 },
  { id: 'ji-a', groupId: 'g-ji', label: '《永乐大典》辑本', shortLabel: '永乐辑', defaultWidth: 200, minWidth: 90 },
  { id: 'ji-b', groupId: 'g-ji', label: '《说郛》辑本', shortLabel: '说郛辑', defaultWidth: 200, minWidth: 90 },
  { id: 'ji-c', groupId: 'g-ji', label: '清儒钞辑本', shortLabel: '清儒钞', defaultWidth: 200, minWidth: 90 },
  { id: 'zhu-a', groupId: 'g-zhu', label: '南宋建安注本', shortLabel: '建安注', defaultWidth: 200, minWidth: 90 },
  { id: 'zhu-b', groupId: 'g-zhu', label: '元刊校注本', shortLabel: '元刊校', defaultWidth: 200, minWidth: 90 },
  { id: 'zhu-c', groupId: 'g-zhu', label: '和刻覆宋注本', shortLabel: '和刻本', defaultWidth: 200, minWidth: 90 },
];

export const HEADWORD_COLUMN: ColumnDef = {
  id: 'headword',
  groupId: '',
  label: '词条',
  shortLabel: '词条',
  defaultWidth: 150,
  minWidth: 88,
};

export const CATEGORIES = ['释诂', '释言', '释训', '释亲', '释器', '释天'] as const;

/* ---------------- 确定性伪随机: 刷新后数据完全一致 ---------------- */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}

const HEAD_CHARS = '云雨风雷山川草木金玉丝竹鸟兽鱼虫日月星辰舟车弓剑衣冠饮食宫室';
const SUFFIX = ['考', '略', '辨', '释', '疏', '诂', '录', '证'];

const SHORT_READINGS = ['阙', '同底本', '作「讹」', '作「俗」', '音近通假', '衍一字', '倒文', '古字'];

const LONG_TEMPLATES = [
  '此句诸本互异: 底本作「{a}」, 此卷作「{b}」, 盖传抄涉下文「{c}」而讹, 校语以为当从底本为长。',
  '残泐不可辨者三字, 以《大典》辑本校之, 疑本作「{a}」; 然钞辑本作「{b}」, 姑存两说, 俟善本再证。',
  '注引旧说云「{a}者, {b}之假也」, 元刊本夺其注十四字, 此本独完, 可正后世传刻之失。',
  '行格局促, 末二字挤刻作一字; 对勘和刻本, 知原作「{a}{b}」, 后人不察, 遂并为「{c}」。',
  '朱笔旁改「{a}」为「{b}」, 改笔与正文出一手, 疑即校者未定之稿, 今仍其旧而附注于此。',
];

const FILL_WORDS = ['幽', '湛', '孚', '鬯', '丕', '厘', '跻', '觐', '赓', '迪', '懋', '毖', '乂', '绥', '笃', '诒'];

/** 生成 3000 条本地样例: 短句与折行长句混合, 同一行各版内容互相关联 */
export function generateRows(count = 3000): RowRecord[] {
  const rng = mulberry32(20261202);
  const rows: RowRecord[] = [];
  for (let seq = 1; seq <= count; seq++) {
    const c1 = HEAD_CHARS[Math.floor(rng() * HEAD_CHARS.length)];
    const c2 = HEAD_CHARS[Math.floor(rng() * HEAD_CHARS.length)];
    const headword = `${c1}${c2}${pick(rng, SUFFIX)}`;
    const category = pick(rng, CATEGORIES);
    const baseA = pick(rng, FILL_WORDS) + pick(rng, FILL_WORDS);
    const baseB = pick(rng, FILL_WORDS) + pick(rng, FILL_WORDS);
    const baseC = pick(rng, FILL_WORDS) + pick(rng, FILL_WORDS);

    const cells: Record<string, string> = {};
    for (const col of COLUMNS) {
      // 约 35% 短句, 65% 折行长句, 形成大量不等高行
      if (rng() < 0.35) {
        cells[col.id] = pick(rng, SHORT_READINGS);
      } else {
        const tpl = pick(rng, LONG_TEMPLATES);
        cells[col.id] = tpl
          .replace('{a}', baseA)
          .replace('{b}', baseB)
          .replace('{c}', baseC);
      }
    }
    rows.push({ id: `row-${seq}`, seq, headword, category, cells });
  }
  return rows;
}
