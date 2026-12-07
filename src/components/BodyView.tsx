import type { MutableRefObject } from 'react';
import type { Block, CollapseBlock, Doc, HeadingBlock } from '../types';
import { blocksOf } from '../model';

interface Props {
  doc: Doc;
  isCollapsed: (id: string) => boolean;
  selectedId: string | null;
  affected: string[];
  flashId: string | null;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onBack: (id: string) => void;
  headingRefs: MutableRefObject<Map<string, HTMLElement>>;
  collapseRefs: MutableRefObject<Map<string, HTMLElement>>;
}

/** 正文视图：字号与提纲层级两种效果同时画出（字号 = fontSize，层级 = 缩进 + H 徽标） */
export default function BodyView(props: Props) {
  const { doc, isCollapsed, selectedId, affected, flashId, onSelect, onToggle, onBack, headingRefs, collapseRefs } = props;

  const setHRef = (id: string) => (el: HTMLElement | null) => {
    if (el) headingRefs.current.set(id, el);
    else headingRefs.current.delete(id);
  };
  const setCRef = (id: string) => (el: HTMLElement | null) => {
    if (el) collapseRefs.current.set(id, el);
    else collapseRefs.current.delete(id);
  };

  const renderHeading = (h: HeadingBlock, insideCollapse = false) => (
    <div
      key={h.id}
      ref={setHRef(h.id)}
      tabIndex={-1}
      role="heading"
      aria-level={h.outlineLevel}
      className={[
        'b-heading',
        selectedId === h.id ? 'sel' : '',
        affected.includes(h.id) ? 'aff' : '',
        flashId === h.id ? 'flash' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ fontSize: h.fontSize, marginLeft: (h.outlineLevel - 1) * 14 }}
      onClick={() => onSelect(h.id)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onBack(h.id);
        }
      }}
    >
      <span className="b-text">{h.text}</span>
      <span className="h-meta">
        H{h.outlineLevel} · {h.fontSize}px{insideCollapse ? ' · 折叠区内' : ''}
        {affected.includes(h.id) ? ' · ⚡被带动' : ''}
      </span>
    </div>
  );

  const renderBlock = (b: Block, insideCollapse = false) => {
    if (b.kind === 'paragraph') return <p key={b.id} className="b-para">{b.text}</p>;
    if (b.kind === 'heading') return renderHeading(b, insideCollapse);
    const c = b as CollapseBlock;
    const closed = isCollapsed(c.id);
    return (
      <section key={c.id} className={`collapse-box${closed ? ' closed' : ''}`}>
        <button ref={setCRef(c.id)} className="collapse-head" onClick={() => onToggle(c.id)}>
          {closed ? '▸' : '▾'} 折叠提示：{c.title}
        </button>
        <div className="collapse-hint">{c.hint}</div>
        {!closed && c.children.map((ch) => renderBlock(ch, true))}
      </section>
    );
  };

  return (
    <div className="body-view">
      <div className="main-col">
        <div className="region-tag">正文区域</div>
        {blocksOf(doc, 'main').map((b) => renderBlock(b))}
      </div>
      <aside className="sidebar-col">
        <div className="region-tag">侧栏区域</div>
        {blocksOf(doc, 'sidebar').map((b) => renderBlock(b))}
      </aside>
    </div>
  );
}
