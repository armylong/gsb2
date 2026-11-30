// 核心数据模型

export type LangCode = 'zh' | 'ar';

export type Direction = 'ltr' | 'rtl';

export interface LangMeta {
  code: LangCode;
  label: string;
  dir: Direction;
}

export const LANGS: Record<LangCode, LangMeta> = {
  zh: { code: 'zh', label: '中文（横排 LTR）', dir: 'ltr' },
  ar: { code: 'ar', label: 'العربية（阿拉伯语 RTL）', dir: 'rtl' },
};

export const LANG_ORDER: LangCode[] = ['zh', 'ar'];

/** 脚注定义：挂在所属段落下，随段落成组移动 */
export interface Footnote {
  id: string;
  text: string;
}

/** 单语言下的一个段落（两种语言用相同 id 配对） */
export interface Paragraph {
  id: string;
  text: string;
  footnotes: Footnote[];
}

export interface LangDoc {
  lang: LangCode;
  title: string;
  paragraphs: Paragraph[];
}

export interface ExhibitMeta {
  code: string;
  name: string;
  hall: string;
}

/** 整块说明牌文档 */
export interface LabelDoc {
  exhibit: ExhibitMeta;
  docs: Record<LangCode, LangDoc>;
}

export type PreviewKind = 'landscape' | 'portrait' | 'phone';

export interface PreviewSize {
  /** 面板宽度（px） */
  width: number;
  /** 面板高度（px），即牌面内容预算 */
  height: number;
}

/** 三种预览各自的宽高；字号/行高等排版参数全预览共用 */
export interface PreviewSettings {
  sizes: Record<PreviewKind, PreviewSize>;
  fontSize: number;
  lineHeight: number;
  headingSize: number;
}

/** 草稿（含尺寸设置，刷新后恢复） */
export interface DraftState {
  doc: LabelDoc;
  settings: PreviewSettings;
  selectedParagraphId: string | null;
}

// ---- 文本标记 ----
// {{短语}}       不可断开的短语（white-space: nowrap）
// <<长词>>       允许任意位置断开的长词（overflow-wrap: anywhere）
// [[fn:脚注id]]  脚注号

export type TokenKind = 'text' | 'nowrap' | 'breakword' | 'fnref';

export interface TextToken {
  kind: TokenKind;
  /** 渲染用文本；fnref 时为脚注定义 id（展示编号由顺序计算） */
  value: string;
}

export const MARKER_RE =
  /\{\{(?<nowrap>[\s\S]+?)\}\}|<<(?<breakword>[\s\S]+?)>>|\[\[fn:(?<fnid>[^\]]+?)\]\]/g;

export interface FnNumbering {
  /** 脚注定义 id -> 展示编号（按文中首次出现顺序，从 1 开始） */
  byId: Record<string, number>;
  /** 本次编号实际用到的脚注定义 id（按顺序） */
  orderedIds: string[];
}
