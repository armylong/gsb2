import type { DraftState, LabelDoc, PreviewSettings } from '../types';
import { LANGS, LANG_ORDER } from '../types';
import { tokenize } from './markup';
import { renumberFootnotes } from './markup';

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** 独立 HTML 里复用同一套 token 渲染规则（无 React 依赖） */
function renderInline(text: string, numbering: Record<string, number>): string {
  return tokenize(text)
    .map((t) => {
      switch (t.kind) {
        case 'nowrap':
          return `<span class="nowrap">${escapeHtml(t.value)}</span>`;
        case 'breakword':
          return `<span class="breakword">${escapeHtml(t.value)}</span>`;
        case 'fnref':
          return numbering[t.value]
            ? `<sup class="fnref">${numbering[t.value]}</sup>`
            : `<sup class="fnref bad" title="缺少脚注定义">?</sup>`;
        default:
          return escapeHtml(t.value);
      }
    })
    .join('');
}

function renderPanel(
  doc: LabelDoc,
  settings: PreviewSettings,
  kind: keyof PreviewSettings['sizes'],
): string {
  const size = settings.sizes[kind];
  return LANG_ORDER.map((lang) => {
    const d = doc.docs[lang];
    const numbering = renumberFootnotes(d.paragraphs.map((p) => p.text));
    const paras = d.paragraphs
      .map(
        (p) =>
          `<p class="para" dir="${LANGS[lang].dir}">${renderInline(p.text, numbering.byId)}</p>`,
      )
      .join('');
    const allFns = d.paragraphs.flatMap((p) =>
      p.footnotes
        .filter((f) => numbering.byId[f.id] !== undefined)
        .map((f) => ({ f, n: numbering.byId[f.id] })),
    );
    const fnBlock = allFns.length
      ? `<footer class="fns" dir="${LANGS[lang].dir}"><ol>${allFns
          .sort((a, b) => a.n - b.n)
          .map(({ f, n }) => `<li value="${n}">${escapeHtml(f.text)}</li>`)
          .join('')}</ol></footer>`
      : '';
    return `
      <section class="panel" style="width:${size.width}px;height:${size.height}px;font-size:${settings.fontSize}px;line-height:${settings.lineHeight};--heading:${settings.headingSize}px" dir="${LANGS[lang].dir}">
        <div class="exhibit">${escapeHtml(doc.exhibit.code)} · ${escapeHtml(doc.exhibit.hall)}</div>
        <h2>${escapeHtml(d.title)}</h2>
        <div class="body">${paras}${fnBlock}</div>
      </section>`;
  }).join('');
}

/**
 * 导出单文件 HTML：数据与三套预览尺寸设置全部内嵌，
 * 同事双击即可看到与当前会话完全相同的排版（含横屏/竖屏/手机宽度）。
 */
export function buildExportHtml(state: DraftState): string {
  const { doc, settings } = state;
  const panels = (Object.keys(settings.sizes) as (keyof PreviewSettings['sizes'])[])
    .map((kind) => {
      const label =
        kind === 'landscape' ? '横屏' : kind === 'portrait' ? '竖屏' : '手机宽度';
      return `<div class="frame"><h3>${label} ${settings.sizes[kind].width}×${settings.sizes[kind].height}px</h3>${renderPanel(doc, settings, kind)}</div>`;
    })
    .join('');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>说明牌预览 · ${escapeHtml(doc.exhibit.name)}</title>
<style>
  body { font-family: system-ui, "PingFang SC", sans-serif; margin: 24px; background:#f4f4f6; color:#1c1c1e; }
  h1 { font-size: 18px; }
  .frames { display: flex; flex-wrap: wrap; gap: 28px; align-items: flex-start; }
  .frame h3 { font-size: 13px; color: #666; margin: 0 0 6px; }
  .panel { background:#fff; border:1px solid #d9d9de; border-radius:10px; padding:14px 16px; overflow:hidden; box-sizing:border-box; box-shadow:0 2px 10px rgba(0,0,0,.06); }
  .exhibit { font-size:.72em; color:#777; margin-bottom:6px; }
  h2 { font-size:var(--heading); margin:.2em 0 .5em; line-height:1.3; }
  .body { display:flex; flex-direction:column; gap:.5em; }
  p.para { margin:0; }
  .nowrap { white-space:nowrap; background:rgba(255,180,0,.18); }
  .breakword { overflow-wrap:anywhere; word-break:break-word; background:rgba(0,120,255,.10); }
  sup.fnref { font-size:.7em; color:#0a58ca; }
  sup.fnref.bad { color:#c0392b; }
  footer.fns { margin-top:.6em; padding-top:.5em; border-top:1px solid #e2e2e6; font-size:.78em; color:#444; }
  footer.fns ol { margin:0; padding-inline-start:1.4em; }
  [dir="rtl"] { font-family: "Geeza Pro", "Segoe UI", system-ui, sans-serif; }
</style></head>
<body>
<h1>${escapeHtml(doc.exhibit.name)} — 只读预览（尺寸随导出时设置）</h1>
<div class="frames">${panels}</div>
</body></html>`;
}

export function downloadHtml(filename: string, html: string): void {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadJson(filename: string, state: DraftState): void {
  const blob = new Blob([JSON.stringify(state, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
