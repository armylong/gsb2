import { useLayoutEffect, useRef } from 'react';
import type { HandoutDoc } from '../model';
import { isBlock } from '../model';
import type { Geometry } from '../layout/geometry';
import type { BlockMetric, LineInfo, Metrics } from '../layout/engine';
import { BlockView } from './BlockView';

interface MeasureLayerProps {
  doc: HandoutDoc;
  geometry: Geometry;
  noteNumber: Record<string, number>;
  onMetrics: (m: Metrics) => void;
}

interface RawLine {
  top: number;
  bottom: number;
  h: number;
}

/** 解析 computed line-height 为 px（unitless 时浏览器已返回使用值 px）。 */
function lineHeightPx(host: HTMLElement, fs: number): number {
  const lh = getComputedStyle(host).lineHeight;
  const n = parseFloat(lh);
  if (Number.isFinite(n) && n > 0) return n;
  return fs * 1.5;
}

/**
 * 测量一个块：
 * - 普通块（h1/h2/p）直接以自身为行宿主；
 * - 例题包装块则分别测量标题与每个 .ex-p（对包装 div 整体取 Range 行框
 *   在 Chrome 下会混入容器矩形与紧凑文字片段，不可用）。
 * 对每个宿主把 Range 矩形按 top 聚类成行，再用真实 line-height 重建行盒，
 * 坐标统一换算到块根边框盒顶部。
 */
function measureBlock(el: HTMLElement): BlockMetric {
  const rootRect = el.getBoundingClientRect();
  const rootTop = rootRect.top;
  const type = (el.dataset.blockType as BlockMetric['type']) ?? 'p';

  const hosts: HTMLElement[] =
    el.classList.contains('blk-example')
      ? [
          ...(el.querySelector<HTMLElement>('.ex-title') ? [el.querySelector<HTMLElement>('.ex-title')!] : []),
          ...Array.from(el.querySelectorAll<HTMLElement>('.ex-p')),
        ]
      : [el];

  const raw: RawLine[] = [];

  for (const host of hosts) {
    const hostRect = host.getBoundingClientRect();
    const hostOffset = hostRect.top - rootTop;
    const fs = parseFloat(getComputedStyle(host).fontSize) || 16;
    const lh = lineHeightPx(host, fs);

    const range = document.createRange();
    range.selectNodeContents(host);
    const rects = Array.from(range.getClientRects())
      .map((r) => ({ top: r.top - hostRect.top, bottom: r.bottom - hostRect.top, h: r.height }))
      .filter((r) => r.h > 0.5 && r.bottom > r.top)
      .sort((a, b) => a.top - b.top);

    // 把同一视觉行上的多个片段（文字、上标）聚成一簇。
    const clusters: { top: number; bottom: number }[] = [];
    for (const r of rects) {
      const cur = clusters[clusters.length - 1];
      if (cur && Math.abs(r.top - cur.top) < Math.max(4, lh * 0.45)) {
        cur.top = Math.min(cur.top, r.top);
        cur.bottom = Math.max(cur.bottom, r.bottom);
      } else {
        clusters.push({ top: r.top, bottom: r.bottom });
      }
    }

    // 首簇文字顶到行盒顶的行距偏移（首行盒顶即宿主内容顶）。
    const lead = clusters.length > 0 ? clusters[0].top : 0;
    for (const c of clusters) {
      const boxTopInHost = c.top - lead;
      raw.push({
        top: hostOffset + boxTopInHost,
        bottom: hostOffset + boxTopInHost + lh,
        h: lh,
      });
    }
  }

  raw.sort((a, b) => a.top - b.top);

  // 合并跨宿主可能的重复/重叠行。
  const lines: LineInfo[] = [];
  for (const ln of raw) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(ln.top - last.top) < 2) {
      last.bottom = Math.max(last.bottom, ln.bottom);
      last.height = last.bottom - last.top;
    } else {
      lines.push({ top: ln.top, bottom: ln.bottom, height: ln.h, cites: [] });
    }
  }

  // 脚注上标分配到垂直重叠最大的标准行盒。
  el.querySelectorAll<HTMLElement>('[data-cite-instance]').forEach((mk) => {
    const mr = mk.getBoundingClientRect();
    const mTop = mr.top - rootTop;
    const mBottom = mr.bottom - rootTop;
    let best = -1;
    let bestOverlap = -1;
    lines.forEach((ln, i) => {
      const ov = Math.max(0, Math.min(mBottom, ln.bottom) - Math.max(mTop, ln.top));
      if (ov > bestOverlap) {
        bestOverlap = ov;
        best = i;
      }
    });
    if (best >= 0) {
      lines[best].cites.push({
        noteId: mk.dataset.noteId as string,
        instanceKey: mk.dataset.citeInstance as string,
      });
    }
  });

  return { id: el.dataset.blockId as string, type, rootH: rootRect.height, lines };
}

/**
 * 离屏测量层：以与校样内容框完全相同的宽度/字号渲染全部块与脚注，
 * 用真实 DOM 行盒得到换行结果（不做字数估算）。
 */
export function MeasureLayer({ doc, geometry: g, noteNumber, onMetrics }: MeasureLayerProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const fnRef = useRef<HTMLDivElement>(null);
  const onMetricsRef = useRef(onMetrics);
  onMetricsRef.current = onMetrics;

  useLayoutEffect(() => {
    let cancelled = false;
    let raf2 = 0;
    let timer = 0;

    const measure = () => {
      if (cancelled) return;
      const surface = surfaceRef.current;
      const fnSurface = fnRef.current;
      if (!surface || !fnSurface) return;

      const blocks: Metrics['blocks'] = {};
      surface.querySelectorAll<HTMLElement>('[data-block-id]').forEach((el) => {
        const metric = measureBlock(el);
        blocks[metric.id] = metric;
      });

      const noteH: Metrics['noteH'] = {};
      fnSurface.querySelectorAll<HTMLElement>('[data-note-height]').forEach((el) => {
        noteH[el.dataset.noteHeight as string] = el.getBoundingClientRect().height;
      });

      onMetricsRef.current({ blocks, noteH });
    };

    // 同步测一次（layout effect 时 DOM 已布局）；字体就绪与延时后补测。
    measure();
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (fonts?.ready) {
      fonts.ready.then(() => {
        raf2 = requestAnimationFrame(measure);
      });
    }
    timer = window.setTimeout(measure, 500);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
    };
  }, [doc, g.contentW, g.fs, g.fnFs, noteNumber]);

  return (
    <div className="measure-layer" aria-hidden="true">
      <div
        ref={surfaceRef}
        className="doc-surface measure-surface"
        style={{ width: g.contentW, fontSize: g.fs }}
      >
        {doc.items.filter(isBlock).map((b) => (
          <BlockView key={b.id} block={b} noteNumber={noteNumber} />
        ))}
      </div>
      <div ref={fnRef} className="fn-measure" style={{ width: g.contentW }}>
        {Object.entries(doc.notes).map(([id, text]) => (
          <div
            key={id}
            className="fn-entry"
            data-note-height={id}
            style={{ fontSize: g.fnFs }}
          >
            <span className="fn-num">[{noteNumber[id] ?? ''}]</span>
            <span className="fn-text">{text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
