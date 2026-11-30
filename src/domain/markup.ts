import { MARKER_RE, type FnNumbering, type TextToken } from '../types';

/**
 * 把含标记的纯文本解析为渲染 token。
 * 标记：{{不可断短语}} / <<允许断开的长词>> / [[fn:脚注id]]
 */
export function tokenize(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  const re = new RegExp(MARKER_RE.source, 'g');
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: 'text', value: text.slice(last, m.index) });
    }
    if (m.groups?.nowrap !== undefined) {
      tokens.push({ kind: 'nowrap', value: m.groups.nowrap });
    } else if (m.groups?.breakword !== undefined) {
      tokens.push({ kind: 'breakword', value: m.groups.breakword });
    } else if (m.groups?.fnid !== undefined) {
      tokens.push({ kind: 'fnref', value: m.groups.fnid });
    }
    last = re.lastIndex;
  }
  if (last < text.length) {
    tokens.push({ kind: 'text', value: text.slice(last) });
  }
  return tokens;
}

/** 去掉全部标记，得到完整可编辑纯文本（用于提示与导出核对） */
export function stripMarkers(text: string): string {
  return tokenize(text)
    .map((t) => (t.kind === 'fnref' ? '' : t.value))
    .join('');
}

/** 收集文本里引用到的脚注定义 id（保持出现顺序、去重） */
export function collectFnRefs(text: string): string[] {
  const ids: string[] = [];
  for (const t of tokenize(text)) {
    if (t.kind === 'fnref' && !ids.includes(t.value)) {
      ids.push(t.value);
    }
  }
  return ids;
}

/**
 * 按段落顺序扫描脚注号引用，生成“从头重新编号”的映射。
 * 移动成组段落之后调用：编号始终按当前文档顺序从 1 开始。
 */
export function renumberFootnotes(paragraphTexts: string[]): FnNumbering {
  const orderedIds: string[] = [];
  for (const text of paragraphTexts) {
    for (const id of collectFnRefs(text)) {
      if (!orderedIds.includes(id)) {
        orderedIds.push(id);
      }
    }
  }
  const byId: Record<string, number> = {};
  orderedIds.forEach((id, i) => {
    byId[id] = i + 1;
  });
  return { byId, orderedIds };
}
