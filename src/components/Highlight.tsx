import { useMemo, type ReactNode } from 'react';
import { findOccurrences, normalizeQuery } from '../lib/text';
import { hitId } from '../lib/search';

interface RangeHighlightProps {
  /** 已包含命中区间的文本（例如结果摘录） */
  text: string;
  start: number;
  end: number;
  active?: boolean;
  markId?: string;
}

/** 渲染一段已知区间的高亮（结果列表摘录使用）。 */
export function HighlightedRange({ text, start, end, active, markId }: RangeHighlightProps) {
  const safeStart = Math.max(0, Math.min(start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(end, text.length));
  return (
    <>
      {text.slice(0, safeStart)}
      <mark
        id={markId}
        className={`hit-mark${active ? ' is-active' : ''}`}
        data-hit-id={markId ? markId.replace(/^mark-/, '') : undefined}
      >
        {text.slice(safeStart, safeEnd)}
      </mark>
      {text.slice(safeEnd)}
    </>
  );
}

interface ParagraphHighlightProps {
  nodeId: string;
  paragraphIndex: number;
  text: string;
  query: string;
  activeHitId: string | null;
}

/**
 * 渲染正文段落：按当前查询做归一化匹配，并用原文偏移把每处命中包成 <mark>。
 * 每个 mark 的 id 与搜索结果 Hit.id 对应，供跳转后滚动 / 聚焦。
 */
export function HighlightedParagraph({
  nodeId,
  paragraphIndex,
  text,
  query,
  activeHitId,
}: ParagraphHighlightProps) {
  const normalizedQuery = useMemo(() => normalizeQuery(query), [query]);
  const occurrences = useMemo(
    () => (normalizedQuery ? findOccurrences(text, normalizedQuery) : []),
    [text, normalizedQuery],
  );

  if (occurrences.length === 0) {
    return <>{text}</>;
  }

  const parts: ReactNode[] = [];
  let cursor = 0;
  occurrences.forEach((m, ordinal) => {
    const id = hitId(nodeId, paragraphIndex, ordinal);
    if (m.start > cursor) {
      parts.push(<span key={`t-${ordinal}`}>{text.slice(cursor, m.start)}</span>);
    }
    parts.push(
      <mark
        key={id}
        id={`mark-${id}`}
        data-hit-id={id}
        tabIndex={-1}
        className={`hit-mark${activeHitId === id ? ' is-active' : ''}`}
      >
        {text.slice(m.start, m.end)}
      </mark>,
    );
    cursor = m.end;
  });
  if (cursor < text.length) {
    parts.push(<span key="t-tail">{text.slice(cursor)}</span>);
  }
  return <>{parts}</>;
}
