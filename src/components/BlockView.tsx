import { Fragment, type ReactNode } from 'react';
import type { ContentBlock, InlineNode } from '../model';

interface InlinesProps {
  nodes: InlineNode[];
  noteNumber: Record<string, number>;
  /** 实例 key 前缀，保证同一注释多次引用时每个上标可独立定位。 */
  instancePrefix: string;
}

/** 渲染行内节点；脚注引用渲染为带 data 属性的上标（点击由外层事件委托处理）。 */
export function Inlines({ nodes, noteNumber, instancePrefix }: InlinesProps) {
  return (
    <>
      {nodes.map((n, i) => {
        if (n.kind === 'text') {
          return <Fragment key={i}>{n.text}</Fragment>;
        }
        const instanceKey = `${instancePrefix}:fn${i}`;
        return (
          <sup key={i} className="fn-ref-sup">
            <span
              className="fn-ref"
              data-note-id={n.noteId}
              data-cite-instance={instanceKey}
              title={`脚注 ${noteNumber[n.noteId] ?? ''}`}
            >
              {noteNumber[n.noteId] ?? '?'}
            </span>
          </sup>
        );
      })}
    </>
  );
}

interface BlockViewProps {
  block: ContentBlock;
  noteNumber: Record<string, number>;
}

/**
 * 块的唯一渲染实现：隐藏测量层、校样整页片段、校样切片窗口都用它，
 * 因此引擎测得的换行/行框与打印输出是同一套布局。
 */
export function BlockView({ block, noteNumber }: BlockViewProps) {
  if (block.type === 'example' && block.example) {
    const ex = block.example;
    return (
      <div className="blk blk-example" data-block-id={block.id} data-block-type={block.type}>
        <div className="ex-title">
          <span className="ex-badge">例题</span>
          {ex.title.replace(/^例题\s*[\d.]+[　\s]*/, '')}
        </div>
        <div className="ex-body">
          {ex.paragraphs.map((p, i) => (
            <p className="ex-p" key={i}>
              <Inlines nodes={p} noteNumber={noteNumber} instancePrefix={`${block.id}-ex${i}`} />
            </p>
          ))}
        </div>
      </div>
    );
  }

  const cls =
    block.type === 'h1' ? 'blk blk-h1' : block.type === 'h2' ? 'blk blk-h2' : 'blk blk-p';
  const content: ReactNode = (
    <Inlines nodes={block.inlines ?? []} noteNumber={noteNumber} instancePrefix={block.id} />
  );

  if (block.type === 'h1') {
    return (
      <h1 className={cls} data-block-id={block.id} data-block-type={block.type}>
        {content}
      </h1>
    );
  }
  if (block.type === 'h2') {
    return (
      <h2 className={cls} data-block-id={block.id} data-block-type={block.type}>
        {content}
      </h2>
    );
  }
  return (
    <p className={cls} data-block-id={block.id} data-block-type={block.type}>
      {content}
    </p>
  );
}
