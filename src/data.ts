import type { CardCatalog, PhotoCard, PhotoGroup, Quality, ScenarioProfile } from './types';

/** 两套可复现的延迟剧本：同一条目每次跑出来的顺序都一样 */
export const SCENARIOS: ScenarioProfile[] = [
  {
    id: 'deterministic',
    label: '剧本一 · 固定延迟',
    description: '每个条目延迟完全固定，按编号可预测，方便反复对照',
  },
  {
    id: 'jitter',
    label: '剧本二 · 抖动乱序',
    description: '固定种子的伪随机抖动，后入视口的条目可能先回来，快速滚动时状态最丰富',
  },
];

export const BATCHES = [
  { id: 'b1', label: '第一批 · 秋景', hueShift: 0 },
  { id: 'b2', label: '第二批 · 冬景', hueShift: 140 },
] as const;

export type BatchId = (typeof BATCHES)[number]['id'];

/** 不同宽高比，卡片高度各不相同 */
const RATIOS: Array<[number, number]> = [
  [4, 3],
  [3, 4],
  [1, 1],
  [16, 9],
  [3, 2],
  [2, 3],
  [4, 5],
  [5, 4],
];

const GROUP_DEFS: Array<{ id: string; label: string; count: number }> = [
  { id: 'A', label: '城市光影', count: 12 },
  { id: 'B', label: '山野行记', count: 12 },
  { id: 'C', label: '海岸拾光', count: 12 },
];

type Trait = PhotoCard['traits'][number];

/** 每个分组里固定安排三类特殊条目 */
const SPECIAL: Record<string, Record<number, Trait[]>> = {
  A: { 4: ['fail-recover'], 7: ['very-slow'], 9: ['renamed'] },
  B: { 2: ['very-slow'], 6: ['fail-recover'], 10: ['renamed'] },
  C: { 1: ['renamed'], 5: ['fail-recover'], 8: ['very-slow'] },
};

export const GROUPS: PhotoGroup[] = GROUP_DEFS.map((g) => {
  const cards: PhotoCard[] = Array.from({ length: g.count }, (_, i) => {
    const [rw, rh] = RATIOS[(i + g.id.charCodeAt(0)) % RATIOS.length];
    return {
      id: `${g.id}-${String(i + 1).padStart(2, '0')}`,
      indexInGroup: i,
      title: `${g.label} ${String(i + 1).padStart(2, '0')} 号`,
      width: rw * 100,
      height: rh * 100,
      traits: SPECIAL[g.id][i] ?? [],
    };
  });
  return { id: g.id, label: g.label, cards };
});

export const ALL_CARDS: PhotoCard[] = GROUPS.flatMap((g) => g.cards);

export function getCard(cardId: string): PhotoCard {
  const card = ALL_CARDS.find((c) => c.id === cardId);
  if (!card) throw new Error(`unknown card ${cardId}`);
  return card;
}

function resourceName(batchId: string, cardId: string, quality: Quality, version: 1 | 2): string {
  const tag = quality === 'low' ? 'lqip' : 'hd';
  return `media/${batchId}/${cardId}.${tag}.v${version}.svg`;
}

/**
 * 生成某批次的资源目录。
 * 同一卡片编号在两个批次里资源名不同（缓存 key 带批次，换批次后内容更新）。
 * 改名条目：服务端只有 v2 新名，但客户端清单刷新前仍引用 v1 旧名（请求会 404），
 * 调用 MockNetwork.refreshManifest() 后清单才切到新名。
 */
export function buildCatalog(batchId: string): Record<string, CardCatalog> {
  const catalog: Record<string, CardCatalog> = {};
  for (const card of ALL_CARDS) {
    const isRenamed = card.traits.includes('renamed');
    const v1 = {
      low: resourceName(batchId, card.id, 'low', 1),
      high: resourceName(batchId, card.id, 'high', 1),
    };
    const v2 = {
      low: resourceName(batchId, card.id, 'low', 2),
      high: resourceName(batchId, card.id, 'high', 2),
    };
    const entry: CardCatalog = {
      // 改名条目清单滞后：先引用旧名，刷新目录后才指向服务端真实存在的新名
      resourceNames: { ...v1 },
      availableNames: isRenamed ? v2 : v1,
    };
    if (isRenamed) {
      entry.renamedFrom = v1;
    }
    if (card.traits.includes('fail-recover')) {
      entry.failFirstTimes = 2;
    }
    if (card.traits.includes('very-slow')) {
      entry.verySlow = true;
    }
    catalog[card.id] = entry;
  }
  return catalog;
}
