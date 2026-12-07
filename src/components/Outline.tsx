import type { MutableRefObject } from 'react';
import type { CollapseBlock, Doc, HeadingBlock } from '../types';
import { blocksOf } from '../model';

interface Props {
  doc: Doc;
  isCollapsed: (id: string) => boolean;
  selectedId: string | null;
  affected: string[];
  onJump: (id: string) => void;
  onToggle: (id: string) => void;
  itemRefs: MutableRefObject<Map<string, HTMLButtonElement>>;
}

/** 阅读提纲：按区域分组；折叠区展开时才列出其内部标题 */
export default function Outline({ doc, isCollapsed, selectedId, affected, onJump, onToggle, itemRefs }: Props) {
  const setRef = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) itemRefs.current.set(id, el);
    else itemRefs.current.delete(id);
  };

  const handleKeys = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const btns = Array.from((e.currentTarget as HTMLElement).querySelectorAll('button'));
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const n = e.key === 'ArrowDown' ? Math.min(i + 1, btns.length - 1) : Math.max(i - 1, 0);
    btns[n].focus();
  };

  const item = (h: HeadingBlock, extraIndent = 0) => (
    <button
      key={h.id}
      ref={setRef(h.id)}
      className={`ol-item${selectedId === h.id ? ' sel' : ''}${affected.includes(h.id) ? ' aff' : ''}`}
      style={{ paddingLeft: 10 + (h.outlineLevel - 1 + extraIndent) * 16 }}
      onClick={() => onJump(h.id)}
      title={`提纲层级 H${h.outlineLevel}，正文字号 ${h.fontSize}px`}
    >
      <span className="ol-text">{h.text}</span>
      <span className="badge">H{h.outlineLevel}</span>
      <span className="badge muted">{h.fontSize}px</span>
      {affected.includes(h.id) && <span className="badge warn">⚡被带动</span>}
    </button>
  );

  return (
    <nav className="outline" aria-label="阅读提纲" onKeyDown={handleKeys}>
      <h2 className="panel-title">阅读提纲</h2>
      <div className="ol-group">正文</div>
      {blocksOf(doc, 'main').map((b) => {
        if (b.kind === 'heading') return item(b);
        if (b.kind === 'collapse') {
          const c = b as CollapseBlock;
          const heads = c.children.filter((x): x is HeadingBlock => x.kind === 'heading');
          const closed = isCollapsed(c.id);
          return (
            <div key={c.id}>
              <button className="ol-item collapse-entry" style={{ paddingLeft: 10 }} onClick={() => onToggle(c.id)}>
                <span className="ol-text">
                  {closed ? '▸' : '▾'} 折叠：{c.title}
                </span>
                <span className="badge muted">{heads.length} 小节</span>
              </button>
              {!closed && heads.map((h) => item(h, 1))}
            </div>
          );
        }
        return null;
      })}
      <div className="ol-group">侧栏</div>
      {blocksOf(doc, 'sidebar')
        .filter((b): b is HeadingBlock => b.kind === 'heading')
        .map((h) => item(h))}
    </nav>
  );
}
