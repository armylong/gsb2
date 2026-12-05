import { Fragment } from 'react';
import { isBlock, type ContentBlock, type HandoutDoc } from '../model';
import type { Geometry } from '../layout/geometry';
import { clipWindowH, type Layout, type PageLayout, type Seg, type Metrics } from '../layout/engine';
import { BlockView } from './BlockView';

function hintName(b: ContentBlock): string {
  if (b.type === 'example') return b.example?.title ?? '例题';
  if (b.type === 'h1' || b.type === 'h2') return '标题';
  return '本段';
}

interface SegmentViewProps {
  seg: Seg;
  block: ContentBlock;
  metrics: Metrics;
  g: Geometry;
  noteNumber: Record<string, number>;
  flash: boolean;
}

/** 单个页面片段：整块直接渲染；跨页切片用固定高度窗口 + 位移裁剪，保证与测量同一 DOM。 */
function SegmentView({ seg, block, metrics, g, noteNumber, flash }: SegmentViewProps) {
  const m = metrics.blocks[block.id];
  if (!m || m.lines.length === 0) return null;
  const whole = seg.start === 0 && seg.end === m.lines.length - 1;
  const flashCls = flash ? ' seg-flash' : '';

  if (whole) {
    return (
      <div className={`seg seg-whole${flashCls}`} data-block-id={block.id} data-seg-kind="whole">
        {seg.gapBefore > 0 && <div className="seg-gap" style={{ height: seg.gapBefore }} />}
        <BlockView block={block} noteNumber={noteNumber} />
      </div>
    );
  }

  const winH = clipWindowH(m, seg);
  const offset = seg.start === 0 ? 0 : m.lines[seg.start].top;
  return (
    <div className={`seg seg-slice${flashCls}`} data-block-id={block.id} data-seg-kind="slice">
      {seg.gapBefore > 0 && <div className="seg-gap" style={{ height: seg.gapBefore }} />}
      {seg.contBefore && (
        <div className="cont-hint" style={{ height: g.hintH, lineHeight: `${g.hintH}px` }}>
          ↑ 接上页 · {hintName(block)}
        </div>
      )}
      <div className="clip-window" style={{ height: winH, overflow: 'hidden' }}>
        <div className="clip-inner" style={{ transform: `translateY(${-offset}px)` }}>
          <BlockView block={block} noteNumber={noteNumber} />
        </div>
      </div>
      {seg.contAfter && (
        <div className="cont-hint" style={{ height: g.hintH, lineHeight: `${g.hintH}px` }}>
          （{hintName(block)}未完，下页继续 ↓）
        </div>
      )}
    </div>
  );
}

interface ProofPageProps {
  page: PageLayout;
  doc: HandoutDoc;
  metrics: Metrics;
  layout: Layout;
  flashBlockId: string | null;
}

export function ProofPage({ page, doc, metrics, layout, flashBlockId }: ProofPageProps) {
  const g = layout.geometry;
  const noteNumber = layout.noteNumber;
  const blockById = new Map(
    doc.items.filter(isBlock).map((b) => [b.id, b as ContentBlock]),
  );

  return (
    <article
      className="sheet"
      data-page-index={page.index}
      style={{ width: g.paperW, height: g.paperH, padding: g.margin }}
    >
      {/* 屏幕-only：内容框边界参考线，打印时隐藏 */}
      <div className="margin-guide screen-only" style={{ inset: g.margin }} />
      <div className="page-tag screen-only" style={{ top: g.margin * 0.3, left: g.margin }}>
        校样第 {page.index + 1} 页 · 版心高 {Math.round(g.contentH)}px
      </div>

      <div className="page-content" style={{ height: g.contentH, fontSize: g.fs }}>
        <div className="page-body">
          {page.segs.map((s, i) => {
            const block = blockById.get(s.blockId);
            if (!block) return null;
            return (
              <SegmentView
                key={`${s.blockId}-${s.start}-${i}`}
                seg={s}
                block={block}
                metrics={metrics}
                g={g}
                noteNumber={noteNumber}
                flash={flashBlockId === s.blockId}
              />
            );
          })}
        </div>

        {/* 弹性留白：把脚注区推到页底，且不小于引擎核算的最小间距 */}
        <div
          className="fn-spacer"
          style={{ flex: '1 1 auto', minHeight: page.footnotes.length > 0 ? g.fnTopGap : 0 }}
        />

        {page.footnotes.length > 0 && (
          <div className="fn-area">
            <div className="fn-rule" style={{ height: 1, marginBottom: g.fnRuleGap }} />
            {page.footnotes.map((f, i) => (
              <div
                key={f.noteId}
                className="fn-entry fn-entry-page"
                data-fn-entry="1"
                data-note-id={f.noteId}
                data-block-id={f.blockId}
                data-instance-key={f.instanceKey}
                role="button"
                tabIndex={0}
                style={{
                  fontSize: g.fnFs,
                  marginBottom: i === page.footnotes.length - 1 ? 0 : g.fnEntryGap,
                }}
                title="点击回到引用处"
              >
                <span className="fn-num">[{f.number}]</span>
                <span className="fn-text">{doc.notes[f.noteId]}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="page-number" style={{ bottom: g.margin * 0.42 }}>
        {page.index + 1}
      </div>
    </article>
  );
}

/** 两页之间的“换页”胶囊：点击可回到下一页首段，或定位手动分页标记。 */
export function PageGap({
  page,
  nextPageIndex,
  totalPages,
}: {
  page: PageLayout;
  nextPageIndex: number;
  totalPages: number;
}) {
  if (page.breakId) {
    return (
      <button
        type="button"
        className="gap-pill gap-pill-break screen-only"
        data-gap-break={page.breakId}
      >
        ✂ 手动分页处（第 {page.index + 1} 页末）· 点击定位分页标记
      </button>
    );
  }
  return (
    <button
      type="button"
      className="gap-pill screen-only"
      data-gap-page={nextPageIndex}
    >
      <Fragment>
        换页 · 第 {page.index + 1} 页 → 第 {nextPageIndex + 1} 页
        {nextPageIndex + 1 <= totalPages ? ' · 点击定位下一段' : ''}
      </Fragment>
    </button>
  );
}
