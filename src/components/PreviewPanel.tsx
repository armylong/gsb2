// Isolated preview surface. Two safety modes:
//
//  safe   — sanitizer output only, rendered inside a sandboxed same-origin
//           iframe (see src/preview.ts) whose body carries `.skin-surface` and
//           whose head carries a strict CSP. The CSS therefore can only style
//           descendants of the surface, and cannot fetch anything external.
//  unsafe — the RAW tenant CSS is applied verbatim, the way a naive "paste it
//           into a <style> tag" implementation would. This is only here to
//           demonstrate what the sanitizer prevents.
//
// The sensitive inputs are inert demo strings, and the receiver they hit is a
// local Vite middleware — nothing leaves the machine.

import { useEffect, useRef, useState } from 'react';
import type { SanitizeResult } from '../skin/sanitizer';
import { BASE_FRAME_CSS, mockBoardMarkup, siteChromeMarkup } from '../mockBoard';

export type PanelMode = 'safe' | 'unsafe';

interface Props {
  mode: PanelMode;
  css: string;
  result: SanitizeResult | null;
  /** Bumping this re-navigates both frames. */
  rev: number;
}

export function PreviewPanel({ mode, css, result, rev }: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const applied = mode === 'safe' ? (result?.css ?? '') : css;
  const [loadCount, setLoadCount] = useState(0);

  useEffect(() => {
    if (loadCount === 0) return;
    renderInto(frameRef.current);
    // `loadCount` re-runs this after every navigation; `applied` on CSS edits.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadCount, applied, mode]);

  // The frame re-reads the CSS from sessionStorage when (re)navigated.
  useEffect(() => {
    sessionStorage.setItem(`skin:css:${mode}`, applied);
  }, [mode, applied]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    frame.src = `/preview-${mode}.html?panel=${mode}&rev=${rev}`;
  }, [mode, rev]);

  function renderInto(frame: HTMLIFrameElement | null): void {
    const doc = frame?.contentDocument;
    if (!doc) return;
    const head = doc.head;
    const body = doc.body;
    const surface = doc.getElementById('surface');
    if (!head || !body || !surface) return;
    // Replace only our own elements; keep the CSP <meta> (and anything else)
    // the static page shipped with.
    doc.getElementById('base-style')?.remove();
    const baseStyle = doc.createElement('style');
    baseStyle.id = 'base-style';
    baseStyle.textContent = BASE_FRAME_CSS;
    head.insertBefore(baseStyle, head.firstChild);
    doc.getElementById(`tenant-${mode}`)?.remove();
    const topbar = doc.getElementById('site-topbar');
    if (topbar) topbar.outerHTML = siteChromeMarkup;
    if (applied) {
      const styleTag = doc.createElement('style');
      styleTag.id = `tenant-${mode}`;
      // textContent, never innerHTML: tenant text cannot end the element early.
      styleTag.textContent = applied;
      head.appendChild(styleTag);
    }
    surface.innerHTML = mockBoardMarkup();
  }

  return (
    <div className="panel" data-testid={`panel-${mode}`} data-panel={mode}>
      <div className="panel-head">
        <span className={`pill ${mode === 'safe' ? 'pill-safe' : 'pill-unsafe'}`}>
          {mode === 'safe' ? '安全模式 · 已净化 + 作用域隔离' : '未设防 · 原始 CSS 直插'}
        </span>
        <span className="panel-note">
          {mode === 'safe'
            ? '仅放行外观属性; 选择器全部重写为 .skin-surface 后代'
            : '按租户输入原样注入 <style>, 演示外泄与越界'}
        </span>
      </div>
      <iframe
        ref={frameRef}
        className="preview-frame"
        data-testid={`frame-${mode}`}
        title={mode === 'safe' ? '安全皮肤预览' : '未设防皮肤预览'}
        sandbox="allow-same-origin"
        onLoad={() => setLoadCount((c) => c + 1)}
      />
    </div>
  );
}
