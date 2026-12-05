import type { RefObject } from 'react';
import { isBreak, type HandoutDoc } from '../model';
import { BlockView } from './BlockView';

export type Selection =
  | { kind: 'block'; id: string }
  | { kind: 'break'; id: string };

interface ManuscriptProps {
  doc: HandoutDoc;
  noteNumber: Record<string, number>;
  selection: Selection;
  scrollRef: RefObject<HTMLDivElement>;
  onSelectBlock: (id: string) => void;
  onSelectBreak: (id: string) => void;
  onInsertBreakAfter: (blockId: string) => void;
  onDeleteBreak: (markerId: string) => void;
}

export function Manuscript({
  doc,
  noteNumber,
  selection,
  scrollRef,
  onSelectBlock,
  onSelectBreak,
  onInsertBreakAfter,
  onDeleteBreak,
}: ManuscriptProps) {
  const breakCount = doc.items.filter(isBreak).length;
  return (
    <aside className="manuscript-pane no-print" aria-label="讲义原稿">
      <div className="pane-head">
        <div>
          <h2>讲义原稿</h2>
          <p>点击段落可在预览中定位；悬停段落可插入手动分页标记</p>
        </div>
        <span className="pane-count">{doc.items.length - breakCount} 块 · {breakCount} 标记</span>
      </div>
      <div className="manuscript-scroll" ref={scrollRef}>
        <div className="ms-card ms-surface">
          <div className="ms-doc-title">
            <h1>{doc.title}</h1>
            {doc.subtitle && <p>{doc.subtitle}</p>}
          </div>
          {doc.items.map((item) => {
            if (isBreak(item)) {
              const selected = selection.kind === 'break' && selection.id === item.id;
              return (
                <div
                  key={item.id}
                  className={`ms-break${selected ? ' is-selected' : ''}`}
                  data-ms-break-id={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectBreak(item.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') onSelectBreak(item.id);
                  }}
                >
                  <span className="ms-break-icon">✂</span>
                  <span className="ms-break-label">手动分页标记 · 此处要求从新页开始</span>
                  <button
                    type="button"
                    className="ms-break-del"
                    aria-label={`删除分页标记 ${item.id}`}
                    title="删除这个分页标记（可撤销）"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteBreak(item.id);
                    }}
                  >
                    删除
                  </button>
                </div>
              );
            }
            const selected = selection.kind === 'block' && selection.id === item.id;
            return (
              <div
                key={item.id}
                className={`ms-block ms-type-${item.type}${selected ? ' is-selected' : ''}`}
                data-ms-block-id={item.id}
                role="button"
                tabIndex={0}
                onClick={() => onSelectBlock(item.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onSelectBlock(item.id);
                }}
              >
                <div className="ms-block-bar">
                  <span className="ms-type-tag">
                    {item.type === 'example'
                      ? '例题'
                      : item.type === 'h1'
                        ? '一级标题'
                        : item.type === 'h2'
                          ? '二级标题'
                          : '正文'}
                  </span>
                  <button
                    type="button"
                    className="ms-insert-break"
                    title="在这一段之后插入手动分页标记"
                    onClick={(e) => {
                      e.stopPropagation();
                      onInsertBreakAfter(item.id);
                    }}
                  >
                    ＋ 此后分页
                  </button>
                </div>
                <BlockView block={item} noteNumber={noteNumber} />
              </div>
            );
          })}
          <div className="ms-end">— 原稿结束 · 共 {Object.keys(doc.notes).length} 条脚注定义 —</div>
        </div>
      </div>
    </aside>
  );
}
