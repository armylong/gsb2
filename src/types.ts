// 影展版面编排台 —— 领域模型类型定义
// 所有数据都是可 JSON 序列化的纯数据, 导出/导入围绕它进行。

export type ProfileId = 'wide' | 'narrow';

/** 一张带编号的样图(色块占位) */
export interface Photo {
  id: string;
  /** 组内编号, 展示为 #01 */
  no: number;
  /** 图题; 样例中同一组的几张图共用同一个标题 */
  title: string;
  /** 占位色块主色 */
  color: string;
}

/** 一组不可拆开的照片(成组移动的最小单元) */
export interface Group {
  id: string;
  /** 组标题(也是组内图片的共同标题) */
  title: string;
  /** 公共浏览顺序 */
  photos: Photo[];
  /** 锁定封面照片 id: 该封面固定、不可改选, 并在宽屏占据固定首位 */
  lockedCoverPhotoId?: string;
  blurb?: string;
}

/** 宽屏摆法: 封面+小图组 / 全小图组 / 通栏封面 */
export type WideMode = 'cover-strip' | 'thumb-grid' | 'hero';

/** 窄屏摆法: 顺序纵排 / 双列 / 三列(默认按浏览顺序) */
export type NarrowLayout = 'stack' | 'grid2' | 'grid3';

export interface WideSpec {
  mode: WideMode;
  /** 宽屏指定的封面照片; 缺省取组内第一张 */
  coverPhotoId?: string;
  /** 封面块占 12 栅格中的列数 2..12 */
  coverSpan: number;
  /** 小图块占列数 1..6 */
  thumbSpan: number;
}

export interface NarrowSpec {
  layout: NarrowLayout;
}

/** 一个尺寸版面的完整状态: 顺序 + 该尺寸独有的特殊摆法 */
export interface Profile<T> {
  id: ProfileId;
  name: string;
  /** 本组在该版面中的组顺序(group id 序列) */
  order: string[];
  /** 顺序是否已偏离公共布局(临时改组) */
  orderCustomized: boolean;
  /** 每个组在该版面下的特殊摆法 */
  specs: Record<string, T>;
}

/** 完整编排数据(导出/导入的主体) */
export interface ExhibitionState {
  app: 'photo-layout-console';
  schemaVersion: 1;
  exhibitionTitle: string;
  /** 公共组库(含公共浏览顺序的图片) */
  groups: Group[];
  /** 共同布局: 组的公共顺序 */
  commonOrder: string[];
  /** 宽屏版面(12 栅格, 可调列宽/封面) */
  wide: Profile<WideSpec>;
  /** 窄屏版面(默认按浏览顺序纵排) */
  narrow: Profile<NarrowSpec>;
}

/** 导出文件外壳 */
export interface ExportFile {
  app: 'photo-layout-console';
  kind: 'layout-export';
  schemaVersion: 1;
  exportedAt: string;
  state: ExhibitionState;
}

export const PROFILE_IDS: readonly ProfileId[] = ['wide', 'narrow'] as const;

export const WIDE_MODE_LABEL: Record<WideMode, string> = {
  'cover-strip': '封面 + 小图组',
  'thumb-grid': '全小图组',
  hero: '通栏封面',
};

export const NARROW_LAYOUT_LABEL: Record<NarrowLayout, string> = {
  stack: '顺序纵排',
  grid2: '双列小图',
  grid3: '三列小图',
};

export const SPAN_LIMITS = {
  cover: { min: 2, max: 12 },
  thumb: { min: 1, max: 6 },
} as const;
