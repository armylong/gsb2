import { memo } from 'react';
import type { ManualNode } from '../data/manual';
import { nodeOrdinalLabel } from '../lib/search';
import { HighlightedParagraph } from './Highlight';

interface ReaderProps {
  doc: ManualNode[];
  openIds: Set<string>;
  onToggle: (id: string) => void;
  query: string;
  activeHitId: string | null;
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`fold-chevron${open ? ' is-open' : ''}`}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M6 3.5 10.5 8 6 12.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface FoldNodeViewProps {
  node: ManualNode;
  /** 该节点在同级中的序号（与 code 段一致，仅用于装饰序号） */
  siblingIndex: number;
  openIds: Set<string>;
  onToggle: (id: string) => void;
  query: string;
  activeHitId: string | null;
}

const FoldNodeView = memo(function FoldNodeView({
  node,
  openIds,
  onToggle,
  query,
  activeHitId,
}: FoldNodeViewProps) {
  const open = openIds.has(node.id);
  const isRule = node.level === 3;
  const bodyId = `fold-body-${node.id}`;
  const childCount = node.children?.length ?? 0;
  const paragraphCount = node.paragraphs?.length ?? 0;

  return (
    <section className={`fold fold-level-${node.level}${open ? ' is-open' : ''}`} data-node-id={node.id}>
      <h3 className="fold-heading">
        <button
          type="button"
          id={`fold-header-${node.id}`}
          className="fold-header"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onToggle(node.id)}
        >
          <span className="fold-chevron-slot">
            <ChevronIcon open={open} />
          </span>
          <span className="fold-code" aria-hidden="true">
            {node.code}
          </span>
          <span className="fold-title">
            <span className="fold-ordinal">{nodeOrdinalLabel(node)}</span>
            <span className="fold-title-name">{node.title}</span>
          </span>
          <span className="fold-meta">
            {isRule ? `${paragraphCount} 段` : `${childCount} 节`}
          </span>
        </button>
      </h3>
      {open && (
        <div id={bodyId} className="fold-body">
          {isRule &&
            node.paragraphs?.map((paragraph, p) => (
              <p key={p} className="paragraph">
                <HighlightedParagraph
                  nodeId={node.id}
                  paragraphIndex={p}
                  text={paragraph}
                  query={query}
                  activeHitId={activeHitId}
                />
              </p>
            ))}
          {!isRule &&
            node.children?.map((child, i) => (
              <FoldNodeView
                key={child.id}
                node={child}
                siblingIndex={i}
                openIds={openIds}
                onToggle={onToggle}
                query={query}
                activeHitId={activeHitId}
              />
            ))}
        </div>
      )}
    </section>
  );
});

export function Reader({ doc, ...rest }: ReaderProps) {
  return (
    <article className="reader" aria-label="借用说明正文">
      <div className="reader-intro">
        <p className="reader-lede">
          这是一份有三层折页的虚构工坊借用说明：<strong>卷 → 节 → 条</strong>。
          直接在上方搜索词，结果会给出每条命中所属的折页路径与附近原句；
          点击结果会自动展开所需路径并把原文定位到具体那一处。
        </p>
      </div>
      <div className="fold-tree">
        {doc.map((node, i) => (
          <FoldNodeView key={node.id} node={node} siblingIndex={i} {...rest} />
        ))}
      </div>
      <footer className="reader-footer">
        <p>云栖工坊 · 虚构借用说明 v2.3（2026-03-01）— 本页全部文字均为演示用虚构内容。</p>
      </footer>
    </article>
  );
}
