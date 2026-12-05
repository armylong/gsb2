// 文档模型：讲义 = 有序的块（标题/正文/例题）与手动分页标记，脚注按 id 引用。

export type PaperId = 'a4' | 'letter';

export interface PaperSpec {
  id: PaperId;
  name: string;
  wMm: number;
  hMm: number;
}

/** 两档纸张：A4 与 Letter（均为纵向）。 */
export const PAPERS: Record<PaperId, PaperSpec> = {
  a4: { id: 'a4', name: 'A4', wMm: 210, hMm: 297 },
  letter: { id: 'letter', name: 'Letter', wMm: 215.9, hMm: 279.4 },
};

/** 行内节点：纯文本 或 脚注引用。 */
export type InlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'fn'; noteId: string };

export type BlockType = 'h1' | 'h2' | 'p' | 'example';

export interface ExampleData {
  title: string;
  /** 例题正文，每个内层数组是一个自然段落（可在宽度内自动换行）。 */
  paragraphs: InlineNode[][];
  /** true = 短例题，空间不够时整块挪走；若整块超过一页则仍可拆开。 */
  keepTogether: boolean;
}

export interface ContentBlock {
  id: string;
  type: BlockType;
  /** h1 / h2 / p 的行内内容（example 块使用 example.paragraphs）。 */
  inlines?: InlineNode[];
  /** type === 'example' 时的例题数据。 */
  example?: ExampleData;
}

export interface BreakMarker {
  id: string;
  type: 'break';
}

export type DocItem = ContentBlock | BreakMarker;

export interface HandoutDoc {
  id: string;
  /** 顶部文档切换标签。 */
  name: string;
  title: string;
  subtitle?: string;
  /** 脚注定义：noteId -> 脚注文本。 */
  notes: Record<string, string>;
  items: DocItem[];
}

/** 影响分页的设置（zoom 只影响预览外观，不参与排版）。 */
export interface LayoutSettings {
  paper: PaperId;
  /** 页边距，毫米，四边一致。 */
  marginMm: number;
  /** 正文字号，CSS px（96dpi 参考下与打印物理尺寸一致）。 */
  fontSize: number;
  /** 预览缩放，仅视觉。 */
  zoom: number;
}

export const DEFAULT_SETTINGS: LayoutSettings = {
  paper: 'a4',
  marginMm: 20,
  fontSize: 16,
  zoom: 0.82,
};

export const isBreak = (item: DocItem): item is BreakMarker => item.type === 'break';
export const isBlock = (item: DocItem): item is ContentBlock => item.type !== 'break';

/** 按文档顺序收集脚注 id 的首次出现顺序，用于全局编号。 */
export function computeNoteOrder(doc: HandoutDoc): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (nodes: InlineNode[]) => {
    for (const n of nodes) {
      if (n.kind === 'fn' && !seen.has(n.noteId)) {
        seen.add(n.noteId);
        order.push(n.noteId);
      }
    }
  };
  for (const item of doc.items) {
    if (isBreak(item)) continue;
    visit(item.inlines ?? []);
    if (item.example) for (const p of item.example.paragraphs) visit(p);
  }
  return order;
}

/** 找到某个块在 doc.items 中的下标。 */
export function blockItemIndex(doc: HandoutDoc, blockId: string): number {
  return doc.items.findIndex((it) => isBlock(it) && it.id === blockId);
}

/** 块的中文类型名（用于 UI 与续读提示）。 */
export function blockLabel(b: ContentBlock): string {
  switch (b.type) {
    case 'h1':
      return '一级标题';
    case 'h2':
      return '二级标题';
    case 'p':
      return '正文段落';
    case 'example':
      return b.example?.title ?? '例题';
  }
}
