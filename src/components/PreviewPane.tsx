import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PreviewDocConfig, PreviewReport } from '../shared/previewDocument';
import { sizesFor } from '../shared/model';

export interface PaneViewport {
  id: string;
  label: string;
  width: number;
}

export interface PaneProps {
  viewport: PaneViewport;
  config: PreviewDocConfig;
  columnPct: number;
  onReport: (report: PreviewReport) => void;
  height?: number;
}

export function PreviewPane({ viewport, config, columnPct, onReport, height = 430 }: PaneProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [html, setHtml] = useState<string>('');
  const [loaded, setLoaded] = useState(false);
  const configRef = useRef(config);
  configRef.current = config;

  // Layout-only updates go through postMessage so the <picture> keeps the
  // candidate the browser already chose — no new document, no reload.
  const postLayout = (pct: number) => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'lab-layout', columnPct: pct, sizes: sizesFor(pct) },
      '*',
    );
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { buildPreviewHtml } = await import('../shared/previewDocument');
      if (cancelled) return;
      setLoaded(false);
      setHtml(buildPreviewHtml({ ...configRef.current, columnPct }, viewport.id));
    })();
    return () => {
      cancelled = true;
    };
    // Rebuild only when the revision or round changes (not on layout nudges).
  }, [config.revision, config.round, viewport.id]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const data = event.data as PreviewReport | { type: string };
      if (!data || data.type !== 'lab-report') return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      const report = data as PreviewReport;
      if (report.paneId !== viewport.id) return;
      if (report.revision !== configRef.current.revision) return;
      onReport(report);
      if (report.naturalWidth > 0) setLoaded(true);
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [onReport, viewport.id]);

  useLayoutEffect(() => {
    postLayout(columnPct);
  }, [columnPct]);

  return (
    <div className="preview-pane">
      <div className="pane-chrome">
        {!loaded && html && (
          <div className="pane-loading">
            <span className="spinner" /> 加载中…
          </div>
        )}
        <div className="viewport-strip" style={{ width: viewport.width }}>
          <span className="vp-id">{viewport.id}</span>
          <span className="vp-label">{viewport.label}</span>
          <span className="vp-size">
            {viewport.width} px · 占栏 {columnPct}%
          </span>
        </div>
        {html && (
          <iframe
            key={`${viewport.id}-${config.revision}-${config.round}`}
            ref={iframeRef}
            title={`${viewport.id} preview`}
            className="pane-frame"
            style={{ width: viewport.width, height }}
            srcDoc={html}
          />
        )}
      </div>
    </div>
  );
}
