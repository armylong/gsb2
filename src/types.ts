/** 档案数据模型：清单 + 页面定义。高精度表只在 TableSpec 中保留尺寸/规模元数据，
 *  真正的大图资源由读取器在表页被实际查看时按需请求。 */

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered?: boolean; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'note'; label?: string; text: string };

export interface TableSpec {
  /** 档案内唯一表 id，如 t-cnc-1 */
  id: string;
  /** 表号，如 A-1 */
  code: string;
  title: string;
  caption: string;
  /** 相对档案目录的图片路径，如 tables/cnc-t1.png */
  src: string;
  /** 固定夹具的原始像素尺寸（测试用于校验规模） */
  width: number;
  height: number;
  /** 表格逻辑规模（列数/数据行数），仅用于元信息展示与核对 */
  columns: number;
  rows: number;
  /** 生成时写入的字节数（固定夹具，便于资源总量核对） */
  bytes?: number;
  sha256?: string;
}

export type PageKind = 'cover' | 'toc' | 'text' | 'table';

export interface PageDef {
  id: string;
  kind: PageKind;
  title: string;
  /** 正文页块；封面/目录可省略 */
  blocks?: Block[];
  /** kind === 'table' 时指向 manifest.tables */
  tableId?: string;
}

export interface ArchiveManifest {
  id: string;
  title: string;
  subtitle: string;
  /** 档案编号，如 GSB-M-50212-A */
  code: string;
  version: string;
  issuer: string;
  updatedAt: string;
  language: 'zh-CN';
  /** 书页设计宽度（CSS px，缩放基准） */
  pageWidth: number;
  pageHeight: number;
  pages: PageDef[];
  tables: Record<string, TableSpec>;
}

export interface ArchiveIndexEntry {
  id: string;
  title: string;
  code: string;
  manifest: string;
}

export interface ArchiveIndex {
  archives: ArchiveIndexEntry[];
  defaults: { left: string; right: string };
  fixture: {
    imageWidth: number;
    imageHeight: number;
    tablesPerArchive: number;
    archives: number;
  };
}

/** 每个档案独立的阅读视图状态（按 archiveId 保存，窗格关闭后仍可原样恢复） */
export interface ArchiveViewState {
  pageIndex: number;
  /** fit = 随窗格宽度自适应；fixed = 用户显式比例 */
  zoomMode: 'fit' | 'fixed';
  /** fixed 模式下相对书页设计尺寸的绝对缩放 */
  zoom: number;
  /** 每个页面对应的归一化滚动位置 0..1，尺寸变化后按比例复位 */
  ratios: Record<string, { x: number; y: number }>;
}

export type SlotId = 'left' | 'right' | 'single';

export type TablePhase =
  | { phase: 'loading'; attempt: number; loaded: number; total: number }
  | { phase: 'retrying'; attempt: number; delayMs: number; reason: string }
  | { phase: 'ready'; bytes: number }
  | { phase: 'error'; message: string };
