// 数据模型:文档 -> 章节(带编号) -> 段落(稳定 id,移动时身份不变)
export interface Para {
  id: string;
  text: string; // 正文,链接以 [[目标|显示文本]] 内联
}

export interface Chapter {
  id: string;
  num: string; // 章节号,如 "2.1"
  title: string;
  paras: Para[];
}

export interface Doc {
  id: string;
  title: string;
  chapters: Chapter[];
}

// 链接目标两种形式:
//  [[docId/章号]] [[docId/章号#段落id]] —— 精确引用
//  [[标题]] —— 按标题引用,可能重名(歧义)
export type LinkTarget =
  | { kind: 'ref'; docId: string; chapter: string; para?: string }
  | { kind: 'title'; title: string };

export type LinkStatus =
  | { kind: 'ok'; docId: string; chapterId: string; paraId?: string }
  | { kind: 'doc-missing'; docId: string } // 目标文档未载入
  | { kind: 'chapter-missing'; docId: string; chapter: string } // 文档在,但章号不存在
  | { kind: 'para-missing'; docId: string; chapter: string; para: string }
  | { kind: 'title-missing'; title: string }
  | { kind: 'ambiguous'; title: string; matches: { docId: string; chapterId: string }[] };

export interface LinkOcc {
  // 链接出现的位置
  docId: string;
  paraId: string;
  index: number; // 段落内第几个链接
  raw: string; // 原始文本 [[...]]
  target: LinkTarget;
  display: string;
  status: LinkStatus;
}

export interface UiState {
  openDocIds: string[]; // 左侧同时打开的文档
  activeDocId: string | null;
  selected: { docId: string; paraId: string } | null; // 上次打开的位置
}

export interface BatchEntry {
  docs: Doc[];
  label: string;
}

export interface AppState {
  docs: Doc[];
  ui: UiState;
  past: BatchEntry[]; // 一次批改 = 一组
  future: BatchEntry[];
}
