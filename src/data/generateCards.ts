import type { CardData, CategoryId } from '../types';

export const CATEGORIES: { id: CategoryId; label: string; color: string }[] = [
  { id: 'nature', label: '自然', color: '#3d7a5f' },
  { id: 'city', label: '城市', color: '#4a6fa5' },
  { id: 'people', label: '人物', color: '#a55b8a' },
  { id: 'food', label: '美食', color: '#b0743a' },
  { id: 'tech', label: '科技', color: '#5a5a9e' },
  { id: 'art', label: '艺术', color: '#9e5a5a' },
  { id: 'animal', label: '动物', color: '#6b8e4e' },
  { id: 'travel', label: '旅行', color: '#3f838c' },
];

const CATEGORY_IDS = CATEGORIES.map((c) => c.id);

const TITLE_WORDS = [
  '晨雾', '山谷', '街角', '夜景', '速写', '方案', '会议', '展架', '海报', '样品',
  '仓库', '码头', '橱窗', '楼顶', '庭院', '轨道', '灯光', '橱窗', '档案', '素材',
  '初稿', '修订', '归档', '预览', '特写', '全景', '背光', '构图', '色卡', '标注',
  '现场', '临时', '备用', '精选', '补拍', '返场', '联调', '验收', '盘点', '交接',
];

/** 可重复的伪随机数发生器，保证每次刷新生成同一批卡片，方便对照演示 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const TOTAL_CARDS = 2400;

export function generateCards(count: number = TOTAL_CARDS): CardData[] {
  const rand = mulberry32(20261208);
  const cards: CardData[] = [];
  for (let i = 0; i < count; i++) {
    const category = CATEGORY_IDS[Math.floor(rand() * CATEGORY_IDS.length)];
    // 标题长度 3~26 个字不等
    const wordCount = 3 + Math.floor(rand() * 24);
    const words: string[] = [];
    for (let j = 0; j < wordCount; j++) {
      words.push(TITLE_WORDS[Math.floor(rand() * TITLE_WORDS.length)]);
    }
    // 内容固有高度 96~248，同列高度有明显差异
    const innerHeight = 96 + Math.floor(rand() * 153);
    cards.push({
      id: i,
      category,
      title: `#${i} ` + words.join('·'),
      innerHeight,
    });
  }
  return cards;
}

export function categoryColor(id: CategoryId): string {
  return CATEGORIES.find((c) => c.id === id)?.color ?? '#666';
}
