import { useState } from 'react';
import type { Section } from '../types';
import type { NumberingResult } from '../engine/numbering';
import { CiteMarker, HiddenCiteMarker } from './CiteMarker';
import { IconUp, IconDown, IconEye, IconEyeOff } from './icons';

interface SectionCardProps {
  section: Section;
  index: number;
  total: number;
  numbering: NumberingResult;
  baseline: NumberingResult;
  focusCanonicalId: string | null;
  flashingGroupId: string | null;
  refLabel: (refId: string) => string;
  onMoveSection: (sectionId: string, direction: -1 | 1) => void;
  onToggleHidden: (sectionId: string) => void;
  onLocateItem: (itemId: string) => void;
  onOpenMove: (groupId: string) => void;
}

export function SectionCard({
  section,
  index,
  total,
  numbering,
  baseline,
  focusCanonicalId,
  flashingGroupId,
  refLabel,
  onMoveSection,
  onToggleHidden,
  onLocateItem,
  onOpenMove,
}: SectionCardProps) {
  const [expanded, setExpanded] = useState(false);
  const citeCount = section.paragraphs.reduce(
    (n, p) => n + p.segments.filter((s) => s.kind === 'cite').reduce((m, g) => m + (g.kind === 'cite' ? g.items.length : 0), 0),
    0,
  );

  return (
    <article
      className={`section-card${section.hidden ? ' is-hidden' : ''}`}
      id={`section-${section.id}`}
      data-section-id={section.id}
    >
      <header className="section-head">
        <div className="section-head-main">
          <span className="section-index" aria-hidden="true">
            {String(index + 1).padStart(2, '0')}
          </span>
          <h2 className="section-title">{section.title}</h2>
          {section.hidden && <span className="tag tag-hidden">已隐藏 · 不参与编号</span>}
          <span className="section-cite-count">{citeCount} 处引用</span>
        </div>
        <div className="section-controls">
          <button
            type="button"
            className="icon-btn"
            title="上移一节"
            aria-label={`上移 ${section.title}`}
            disabled={index === 0}
            onClick={() => onMoveSection(section.id, -1)}
          >
            <IconUp size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="下移一节"
            aria-label={`下移 ${section.title}`}
            disabled={index === total - 1}
            onClick={() => onMoveSection(section.id, 1)}
          >
            <IconDown size={16} />
          </button>
          <button
            type="button"
            className={`icon-btn icon-btn-text${section.hidden ? ' is-active' : ''}`}
            title={section.hidden ? '恢复显示本节' : '暂时隐藏本节（编号与书目会重算）'}
            aria-pressed={section.hidden}
            onClick={() => onToggleHidden(section.id)}
          >
            {section.hidden ? <IconEyeOff size={16} /> : <IconEye size={16} />}
            <span>{section.hidden ? '显示' : '隐藏'}</span>
          </button>
        </div>
      </header>

      {section.hidden && !expanded ? (
        <div className="section-hidden-notice">
          <p>
            本节已暂时隐藏：它的引用不参与当前编号，末尾资料表也不再为其中的资料占位；
            其余章节的编号已随之重排。
          </p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(true)}>
            展开查看本节内容
          </button>
        </div>
      ) : (
        <div className="section-body">
          {section.paragraphs.map((paragraph) => (
            <p className="paragraph" key={paragraph.id}>
              {paragraph.segments.map((seg) => {
                if (seg.kind === 'text') {
                  return <span key={seg.id}>{seg.text}</span>;
                }
                const view = numbering.groups.get(seg.id);
                if (section.hidden || !view) {
                  return (
                    <HiddenCiteMarker
                      key={seg.id}
                      groupId={seg.id}
                      labels={seg.items.map((i) => refLabel(i.refId))}
                      onOpenMove={onOpenMove}
                    />
                  );
                }
                return (
                  <CiteMarker
                    key={seg.id}
                    view={view}
                    baseline={baseline}
                    focusCanonicalId={focusCanonicalId}
                    flashingGroupId={flashingGroupId}
                    onLocateItem={onLocateItem}
                    onOpenMove={onOpenMove}
                  />
                );
              })}
            </p>
          ))}
          {section.hidden && (
            <div className="section-hidden-foot">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(false)}>
                收起本节
              </button>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
