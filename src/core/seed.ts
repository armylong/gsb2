import type { Board, Group, Item } from '../types';

export const SEED_VERSION = 1;

function item(partial: Partial<Item> & Pick<Item, 'id' | 'kind' | 'x' | 'y'>): Item {
  return {
    groupId: null,
    w: partial.kind === 'text' ? 300 : 180,
    h: partial.kind === 'text' ? 300 : 120,
    rotation: 0,
    text: partial.kind === 'text' ? '字' : '',
    fontSize: 280,
    direction: 'right',
    color: '#1f3b57',
    ...partial,
  } as Item;
}

function letters(prefix: string, chars: string[], startX: number, y: number, step: number, groupId: string): Item[] {
  return chars.map((ch, idx) =>
    item({
      id: `${prefix}-${idx + 1}`,
      kind: 'text',
      x: startX + idx * step,
      y,
      text: ch,
      groupId,
      fontSize: 300,
      w: 300,
      h: 320,
    }),
  );
}

function arrow(id: string, x: number, y: number, direction: Item['direction'], extra: Partial<Item> = {}): Item {
  return item({ id, kind: 'arrow', x, y, direction, w: 170, h: 90, color: '#c47a2c', ...extra });
}

function buildBoards(): Board[] {
  const east: Board = {
    id: 'east',
    name: '东墙',
    subtitle: '横题字 · 主要展示面',
    width: 6000,
    height: 2600,
    verticalGuides: [
      { id: 'e-v1', position: 300, label: '左留白 300' },
      { id: 'e-v2', position: 3000, label: '中线' },
      { id: 'e-v3', position: 5700, label: '右留白 300' },
    ],
    horizontalGuides: [
      { id: 'e-h1', position: 700, label: '字顶' },
      { id: 'e-h2', position: 1700, label: '字底' },
      { id: 'e-h3', position: 2200, label: '箭头带' },
    ],
    items: [
      ...letters('e-t', ['校', '园', '文', '化', '节'], 900, 1200, 660, 'g-east-title'),
      arrow('e-a1', 540, 1500, 'right'),
      arrow('e-a2', 5460, 1500, 'left'),
      item({
        id: 'e-caption',
        kind: 'text',
        x: 3000,
        y: 2150,
        text: '第十届 · 主会场',
        fontSize: 150,
        w: 1200,
        h: 180,
        color: '#6b7280',
        note: '副标题，与横题字中轴对齐',
      }),
    ],
    view: { scale: 0.11, panX: 24, panY: 20, viewportW: 900, viewportH: 520 },
    accent: '#2f6b8f',
    note: '主展墙：横题字居中，左右箭头指向入口',
  };

  const west: Board = {
    id: 'west',
    name: '西墙',
    subtitle: '导览箭头 · 侧翼展示面',
    width: 4800,
    height: 2400,
    verticalGuides: [
      { id: 'w-v1', position: 240, label: '左留白 240' },
      { id: 'w-v2', position: 2400, label: '中线' },
      { id: 'w-v3', position: 4560, label: '右留白 240' },
    ],
    horizontalGuides: [
      { id: 'w-h1', position: 560, label: '上带' },
      { id: 'w-h2', position: 1400, label: '中带' },
      { id: 'w-h3', position: 2000, label: '下带' },
    ],
    items: [
      ...letters('w-t', ['校', '园', '文', '化', '节'], 720, 1100, 660, 'g-west-title'),
      arrow('w-a1', 2400, 1760, 'up'),
      item({
        id: 'w-note',
        kind: 'text',
        x: 2400,
        y: 2270,
        text: '由此进体育馆',
        fontSize: 130,
        w: 900,
        h: 150,
        color: '#6b7280',
      }),
    ],
    view: { scale: 0.12, panX: 30, panY: 30, viewportW: 900, viewportH: 460 },
    accent: '#a05a2c',
    note: '侧墙：箭头向上指向体育馆入口',
  };
  return [east, west];
}

function buildGroups(): Group[] {
  return [
    { id: 'g-east-title', name: '东墙横题字', color: '#2f6b8f', boardId: 'east' },
    { id: 'g-west-title', name: '西墙横题字', color: '#a05a2c', boardId: 'west' },
  ];
}

export function createSeed(): { boards: Board[]; groups: Group[] } {
  return { boards: buildBoards(), groups: buildGroups() };
}
