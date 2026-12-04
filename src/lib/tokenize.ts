// 分句与分词。每个词元带原文区间、当前规则下的比较形(norm)和忽略规则下的归一形(canon)。
export interface Token {
  text: string; // 原文字形
  norm: string; // 当前规则下参与比较的形式(可能为 '' 表示透明)
  canon: string; // 忽略空格标点后的归一形式, 用于决定的指纹
  start: number; // 在原文中的偏移
  end: number;
}

export interface Sentence {
  index: number;
  text: string; // 原句(含标点)
  norm: string; // 当前规则下整句的比较形
  start: number;
  end: number;
  tokens: Token[];
}

const SENT_END = new Set(['。', '!', '?', '；', '！', '？', ';', '\n']);
const PUNCT_RE = /^[，。、；：？！""''「」『』（）《》〈〉…—·,.;:?!"'()\[\]{}<>~\-]$/;
const SPACE_RE = /^\s+$/;
// 英文/数字整体成词, 汉字逐字成词, 标点与空白各自成词
const TOKEN_RE = /[A-Za-z0-9]+(?:[.'-][A-Za-z0-9]+)*|\s+|[^\sA-Za-z0-9]/gu;

export function tokenize(text: string, ignore: boolean): Sentence[] {
  const sentences: Sentence[] = [];
  let start = 0;
  let index = 0;
  const emit = (s: number, e: number) => {
    const slice = text.slice(s, e);
    if (slice.trim() === '') return;
    const tokens: Token[] = [];
    TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TOKEN_RE.exec(slice))) {
      const t = m[0];
      const ignorable = PUNCT_RE.test(t) || SPACE_RE.test(t);
      tokens.push({
        text: t,
        norm: ignore && ignorable ? '' : t,
        canon: ignorable ? '' : t,
        start: s + m.index,
        end: s + m.index + t.length,
      });
    }
    sentences.push({
      index: index++,
      text: slice,
      norm: tokens.map((t) => t.norm).join(''),
      start: s,
      end: e,
      tokens,
    });
  };
  for (let i = 0; i < text.length; i++) {
    if (SENT_END.has(text[i])) {
      emit(start, i + 1);
      start = i + 1;
    }
  }
  if (start < text.length) emit(start, text.length);
  return sentences;
}
