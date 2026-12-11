// 总览入口 —— 冷开时浏览器只取这个 bundle(对照细看在 detail.ts,动态 import)。
import type { Manifest, VersionId } from '../shared/types';
import { segCovers, paperToSeg, apply } from '../shared/coords';
import { Pane, drawMarks, type View, type MarkItem } from '../shared/viewer';
import { store } from './store';
import type { DetailApi } from './detail';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const ovCanvas = $('#overview') as unknown as HTMLCanvasElement;
const ovWrap = $('#ovWrap');
const ctx = ovCanvas.getContext('2d')!;

let manifest: Manifest;
let ovVersion: VersionId = 'A';
const pane = new Pane(3); // 总览只用 L3 及更低清层,不取高清瓦片
const view: View = { cx: 0, cy: 0, scale: 0.05 };
let fitScale = 0.05;
let renderQueued = false;

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function marks(): MarkItem[] {
  const out: MarkItem[] = manifest.defects.map(d => ({
    id: d.id, kind: d.kind, x: d.x, y: d.y, r: d.r,
    color: '#ff5a4e', dashed: false, selected: store.selected === d.id,
  }));
  for (const a of store.annotations) {
    out.push({
      id: a.id, kind: a.kind, x: a.x, y: a.y, r: a.r,
      color: '#6db3ff', dashed: !a.saved, selected: store.selected === a.id,
    });
  }
  return out;
}

function render() {
  pane.render(ctx, manifest, ovVersion, view, queueRender);
  drawMarks(ctx, view, marks());
  const s = pane.stats;
  $('#ovStatus').textContent =
    s.pending > 0 ? `总览图加载中… ${s.pending}` : s.failed > 0 ? `有 ${s.failed} 张总览图加载失败` : '';
  if (!api.overviewReady && s.pending === 0) {
    api.overviewReady = true;
    api.overviewReadyAt = performance.now();
  }
}

function resize() {
  const r = ovWrap.getBoundingClientRect();
  ovCanvas.width = Math.max(50, Math.round(r.width));
  ovCanvas.height = Math.max(50, Math.round(r.height));
  queueRender();
}

function fitView() {
  fitScale = Math.min(ovCanvas.width / manifest.paper.w, ovCanvas.height / manifest.paper.h);
  view.scale = fitScale;
  view.cx = manifest.paper.w / 2;
  view.cy = manifest.paper.h / 2;
}

// ---------- 交互:平移 / 缩放 / 点选 ----------
let drag: { x: number; y: number; moved: boolean } | null = null;
ovCanvas.addEventListener('pointerdown', e => {
  drag = { x: e.clientX, y: e.clientY, moved: false };
  ovCanvas.setPointerCapture(e.pointerId);
});
ovCanvas.addEventListener('pointermove', e => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
  if (drag.moved) {
    view.cx -= dx / view.scale;
    view.cy -= dy / view.scale;
    drag.x = e.clientX; drag.y = e.clientY;
    pane.gen++;
    queueRender();
  }
});
ovCanvas.addEventListener('pointerup', e => {
  const wasDrag = drag?.moved;
  drag = null;
  if (wasDrag) return;
  const r = ovCanvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const hit = marks().find(mk => {
    const mx = (mk.x - view.cx) * view.scale + ovCanvas.width / 2;
    const my = (mk.y - view.cy) * view.scale + ovCanvas.height / 2;
    const rad = mk.kind === 'circle' ? Math.max(10, mk.r * view.scale) : 10;
    return Math.hypot(sx - mx, sy - my) <= rad + 4;
  });
  if (hit) {
    store.select(hit.id);
    void openDetailAt(hit.x, hit.y, hit.id);
  }
});
ovCanvas.addEventListener('wheel', e => {
  e.preventDefault();
  const r = ovCanvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const k = Math.exp(-e.deltaY * 0.0012);
  const ns = Math.min(0.5, Math.max(fitScale * 0.5, view.scale * k));
  const px = view.cx + (sx - ovCanvas.width / 2) / view.scale;
  const py = view.cy + (sy - ovCanvas.height / 2) / view.scale;
  view.cx = px - (sx - ovCanvas.width / 2) / ns;
  view.cy = py - (sy - ovCanvas.height / 2) / ns;
  view.scale = ns;
  pane.gen++;
  queueRender();
}, { passive: false });

// ---------- 侧栏 ----------
function renderSide() {
  const dl = $('#defectList');
  dl.innerHTML = '';
  for (const d of manifest.defects) {
    const li = document.createElement('li');
    if (store.selected === d.id) li.className = 'sel';
    li.innerHTML = `<span class="tag d">${d.id}</span><span class="note">${d.note}</span>`;
    li.onclick = () => { store.select(d.id); void openDetailAt(d.x, d.y, d.id); };
    dl.appendChild(li);
  }
  const al = $('#annoList');
  al.innerHTML = '';
  for (const a of store.annotations) {
    const li = document.createElement('li');
    if (store.selected === a.id) li.className = 'sel';
    const draft = store.drafts.get(a.id);
    const text = draft ?? a.text;
    li.innerHTML =
      `<span class="tag a">${a.id}</span><span class="note">${text ? escapeHtml(text) : '(未填备注)'}</span>` +
      (a.saved ? '' : '<span class="unsaved">未保存</span>');
    li.onclick = () => { store.select(a.id); void openDetailAt(a.x, a.y, a.id); };
    al.appendChild(li);
  }
}
function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}

// ---------- 对照细看(懒加载) ----------
let detailMod: Promise<typeof import('./detail')> | null = null;
let detail: DetailApi | null = null;
async function openDetailAt(x: number, y: number, focusId?: string) {
  detailMod ??= import('./detail');
  const mod = await detailMod;
  detail ??= mod.createDetail({
    manifest, store,
    host: $('#detailHost'),
    placeholder: $('#detailPlaceholder'),
  });
  detail.openAt(x, y, focusId);
}

// ---------- 核对接口(自动复核脚本用) ----------
const api: Record<string, any> = {
  overviewReady: false,
  overviewReadyAt: 0,
  openCheck(i: number) {
    const c = manifest.checks[i];
    store.select(null);
    return openDetailAt(c.x, c.y);
  },
  openDefect(id: string) {
    const d = manifest.defects.find(v => v.id === id)!;
    store.select(id);
    return openDetailAt(d.x, d.y, id);
  },
  closeDetail() { detail?.close(); },
  detailOpen: () => !!detail?.isOpen(),
  detailSettled: () => !!detail && detail.settled(),
  detailView: () => detail?.getView(),
  paneVersions: () => detail?.paneVersions(),
  setPaneVersion: (i: 0 | 1, v: VersionId) => detail?.setPaneVersion(i, v),
  coverageNotes: () => detail?.coverageNotes(),
  tileStates: () => detail?.tileStates(),
  retryFailed: () => detail?.retryFailed(),
  setDraft: (id: string, t: string) => { store.setDraft(id, t); },
  saveAnnotation: (id: string) => store.save(id),
  addAnnotationAt: (paneIdx: 0 | 1, sx: number, sy: number, kind: 'point' | 'circle', rScreen = 0) =>
    detail?.addAnnotationAt(paneIdx, sx, sy, kind, rScreen),
  bannerVisible: () => !!detail?.bannerVisible(),
  showExtraPhoto: () => detail?.showExtraPhoto(),
  extraPhotoLoaded: () => !!detail?.extraPhotoLoaded(),
  state: () => ({
    annotations: store.annotations.map(a => ({ ...a })),
    drafts: Object.fromEntries(store.drafts),
    selected: store.selected,
    staleArrivals: pane.staleArrivals + (detail?.staleArrivals() ?? 0),
    ovStats: pane.stats,
    ovView: { ...view },
  }),
  checkResult(i: number) {
    const c = manifest.checks[i];
    const out: Record<string, number> = {};
    for (const v of ['A', 'B'] as VersionId[]) {
      const seg = manifest.segments.find(s => s.version === v && segCovers(s, c.x, c.y))!;
      const p = apply(paperToSeg(seg), c.x, c.y);
      const e = c.expect[v]!;
      out['err' + v] = Math.hypot(p.x - e.ix, p.y - e.iy);
      const probe = detail?.probeSerial(c.x, c.y, v);
      out['serialDark' + v] = probe?.dark ?? -1;
      out['scale' + v] = probe?.scale ?? 0;
      out['level' + v] = probe?.level ?? -1;
    }
    return out;
  },
};
(window as any).__review = api;

// ---------- 启动 ----------
async function init() {
  manifest = await (await fetch('data/manifest.json')).json();
  store.load();
  store.subscribe(() => { renderSide(); queueRender(); });
  resize();
  new ResizeObserver(resize).observe(ovWrap);
  fitView();
  renderSide();
  render();
}
void init();
