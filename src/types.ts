export type Region = 'main' | 'sidebar';

export interface ParagraphBlock {
  id: string;
  kind: 'paragraph';
  region: Region;
  text: string;
}

export interface HeadingBlock {
  id: string;
  kind: 'heading';
  region: Region;
  text: string;
  /** 显示字号 px —— 只影响正文里的视觉大小 */
  fontSize: number;
  /** 提纲层级 1..4 —— 只影响提纲里的归属 */
  outlineLevel: number;
}

export interface CollapseBlock {
  id: string;
  kind: 'collapse';
  region: Region;
  title: string;
  hint: string;
  children: Array<ParagraphBlock | HeadingBlock>;
}

export type Block = ParagraphBlock | HeadingBlock | CollapseBlock;

export interface Doc {
  id: string;
  title: string;
  blocks: Block[];
}

export type WarningKind = 'skip' | 'duplicate' | 'empty';

export interface DocWarning {
  id: string;
  kind: WarningKind;
  headingIds: string[];
  message: string;
}

export interface LogEntry {
  seq: number;
  time: string;
  docId: string;
  type: 'fontSize' | 'level' | 'baseline' | 'expand' | 'insert';
  headingId?: string;
  headingText?: string;
  detail: string;
}

export interface BaselineHeading {
  id: string;
  text: string;
  fontSize: number;
  outlineLevel: number;
  region: Region;
}

export interface Baseline {
  docId: string;
  savedAt: string;
  headings: BaselineHeading[];
}

export interface DiffEntry {
  id: string;
  text: string;
  status: 'added' | 'removed' | 'changed' | 'same';
  changes?: string[];
}
