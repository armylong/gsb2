import type { ExhibitionState, Group, WideSpec, NarrowSpec } from '../types';

/** 新增样图时轮换的占位色块 */
export const NEW_PHOTO_COLORS = [
  '#c8553d',
  '#2f5d50',
  '#355070',
  '#b5838d',
  '#e09f3e',
  '#6d597a',
  '#457b9d',
  '#80b918',
  '#9b2226',
  '#0077b6',
];

function photo(id: string, no: number, title: string, color: string) {
  return { id, no, title, color };
}

const gCover: Group = {
  id: 'g-cover',
  title: '山影序章',
  blurb: '开幕组 · 含锁定封面, 宽屏固定首位',
  lockedCoverPhotoId: 'p-cover-01',
  photos: [
    photo('p-cover-01', 1, '山影序章', '#26344f'),
    photo('p-cover-02', 2, '山影序章', '#46608f'),
    photo('p-cover-03', 3, '山影序章', '#7d97c2'),
  ],
};

const gMist: Group = {
  id: 'g-mist',
  title: '雾中君山',
  blurb: '四张同标题的系列色块',
  photos: [
    photo('p-mist-01', 1, '雾中君山', '#7c9885'),
    photo('p-mist-02', 2, '雾中君山', '#a8bfae'),
    photo('p-mist-03', 3, '雾中君山', '#5d7d6b'),
    photo('p-mist-04', 4, '雾中君山', '#cdd9cf'),
  ],
};

const gLake: Group = {
  id: 'g-lake',
  title: '湖畔四季',
  photos: [
    photo('p-lake-01', 1, '湖畔四季', '#2f7f9e'),
    photo('p-lake-02', 2, '湖畔四季', '#57b3c4'),
    photo('p-lake-03', 3, '湖畔四季', '#a7d9e2'),
  ],
};

const gStreet: Group = {
  id: 'g-street',
  title: '街角光影',
  photos: [
    photo('p-street-01', 1, '街角光影', '#c96f4a'),
    photo('p-street-02', 2, '街角光影', '#e0a37a'),
    photo('p-street-03', 3, '街角光影', '#b84a3c'),
    photo('p-street-04', 4, '街角光影', '#f0cf94'),
    photo('p-street-05', 5, '街角光影', '#7fa68c'),
  ],
};

const gNight: Group = {
  id: 'g-night',
  title: '夜航',
  photos: [
    photo('p-night-01', 1, '夜航', '#1b2440'),
    photo('p-night-02', 2, '夜航', '#41548a'),
  ],
};

export const SAMPLE_GROUPS: Group[] = [gCover, gMist, gLake, gStreet, gNight];

export const SAMPLE_COMMON_ORDER = ['g-cover', 'g-mist', 'g-lake', 'g-street', 'g-night'];

export function defaultWideSpec(group: Group): WideSpec {
  return {
    mode: 'cover-strip',
    coverPhotoId: group.photos[0]?.id,
    coverSpan: 7,
    thumbSpan: 3,
  };
}

export function defaultNarrowSpec(): NarrowSpec {
  return { layout: 'stack' };
}

/** 内置样例: 5 个组 / 17 张编号色块, 含同标题系列与锁定封面组 */
export function createSampleState(): ExhibitionState {
  const wideSpecs: Record<string, WideSpec> = {};
  const narrowSpecs: Record<string, NarrowSpec> = {};
  for (const g of SAMPLE_GROUPS) {
    wideSpecs[g.id] = defaultWideSpec(g);
    narrowSpecs[g.id] = defaultNarrowSpec();
  }

  // 宽屏各自的特殊摆法(演示「各自特殊摆法」)
  wideSpecs['g-cover'] = {
    mode: 'hero',
    coverPhotoId: 'p-cover-01',
    coverSpan: 12,
    thumbSpan: 3,
  };
  wideSpecs['g-mist'] = { mode: 'cover-strip', coverPhotoId: 'p-mist-01', coverSpan: 7, thumbSpan: 3 };
  wideSpecs['g-lake'] = { mode: 'cover-strip', coverPhotoId: 'p-lake-01', coverSpan: 8, thumbSpan: 2 };
  wideSpecs['g-street'] = { mode: 'thumb-grid', coverSpan: 7, thumbSpan: 2 };
  wideSpecs['g-night'] = { mode: 'hero', coverPhotoId: 'p-night-01', coverSpan: 12, thumbSpan: 4 };

  // 窄屏也有各自的特殊摆法(默认纵排, 但样例里给出双列/三列变化)
  narrowSpecs['g-cover'] = { layout: 'stack' };
  narrowSpecs['g-mist'] = { layout: 'stack' };
  narrowSpecs['g-lake'] = { layout: 'grid2' };
  narrowSpecs['g-street'] = { layout: 'grid3' };
  narrowSpecs['g-night'] = { layout: 'stack' };

  return {
    app: 'photo-layout-console',
    schemaVersion: 1,
    exhibitionTitle: '雾光 · 在线摄影展',
    groups: SAMPLE_GROUPS.map((g) => ({ ...g, photos: g.photos.map((p) => ({ ...p })) })),
    commonOrder: [...SAMPLE_COMMON_ORDER],
    wide: {
      id: 'wide',
      name: '宽屏版面',
      order: [...SAMPLE_COMMON_ORDER],
      orderCustomized: false,
      specs: wideSpecs,
    },
    narrow: {
      id: 'narrow',
      name: '窄屏版面',
      order: [...SAMPLE_COMMON_ORDER],
      orderCustomized: false,
      specs: narrowSpecs,
    },
  };
}
