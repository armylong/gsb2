// 对照细看 —— 懒加载模块。冷开不取;首次打开缺损时才 import。
// 两个窗格共享同一纸面视图(中心+缩放),各自渲染一个版本,
// 因此同一处的标记在两版上都贴住原来的笔迹。
import type { Manifest, VersionId } from '../shared/types';
import { Pane, drawMarks, type View, type MarkItem } from '../shared/viewer';
import { store, type Annotation } from './store';

export interface DetailApi {
  openAt(x: number, y: number, focusId?: string): void;
  close(): void;
  isOpen(): boolean;
  settled(): boolean;
  getView(): View;
  paneVersions(): [VersionId, VersionId];
  setPaneVersion(i: 0 | 1, v: VersionId): void;
  coverageNotes(): (string | null)[];
  tileStates(): { pending: number; failed: number }[];
  retryFailed(): void;
  staleArrivals(): number;
  addAnnotationAt(paneIdx: 0 | 1, sx: number, sy: number, kind: 'point' | 'circle', rScreen?: number): string;
  bannerVisible(): boolean;
  showExtraPhoto(): void;
  extraPhotoLoaded(): boolean;
  probeSerial(x: number, y: number, v: VersionId): { scale: number; dark: number; level: number } | null;
}

interface Opts {
  manifest: Manifest;
  store: typeof store;
  host: HTMLElement;
  placeholder: HTMLElement;
}

type Mode = 'pan' | 'point' | 'circle';

export function createDetail(opts: Opts): DetailApi {
  const { manifest, host, placeholder } = opts;
  const view: View = { cx: 0, cy: 0, scale: 1.2 };
  const versions: [VersionId, VersionId] = ['A', 'B'];
  const panes = [new Pane(0), new Pane(0)];
  const renderedGen = [-1, -1];
  let open = false;
  let mode: Mode = 'pan';
  let bannerTimer = 0;

  // ---------- DOM ----------
  host.innerHTML = '';
  host.appendChild(placeholder);
  const bar = el('div', '', 'detailBar-host');
  bar.id = 'detailBar';
  const posLabel = el('span', '', 'pos') as HTMLSpanElement;
  const btnPan = mkBtn('平移'), btnPoint = mkBtn('点记'), btnCircle = mkBtn('圈选');
  const btnClose = mkBtn('关闭对照');
  bar.append(label('对照细看'), posLabel, btnPan, btnPoint, btnCircle, btnClose);
  const panesRow = el('div');
  panesRow.id = 'panes';
  const paneEls = [0, 1].map(i => {
    const root = el('div'); root.className = 'pane';
    const head = el('div'); head.className = 'paneHead';
    const sel = document.createElement('select');
    for (const v of ['A', 'B'] as VersionId[]) {
      const o = document.createElement('option');
      o.value = v; o.textContent = manifest.versions[v].label;
      sel.appendChild(o);
    }
    sel.value = versions[i];
    sel.onchange = () => api.setPaneVersion(i as 0 | 1, sel.value as VersionId);
    const cov = el('span', '', 'cov');
    const tiles = el('span', '', 'tiles');
    head.append(label(`版本`), sel, cov, tiles);
    const wrap = el('div'); wrap.className = 'paneCanvasWrap';
    const canvas = document.createElement('canvas');
    wrap.appendChild(canvas);
    root.append(head, wrap);
    panesRow.appendChild(root);
    return { root, head, sel, cov, tiles, wrap, canvas, ctx: canvas.getContext('2d')! };
  });
  // 备注编辑器
  const editor = el('div'); editor.id = 'annoEditor'; editor.hidden = true;
  const edTitle = el('div', '', 'title');
  const edInput = document.createElement('input');
  edInput.placeholder = '备注:指向纸面上的实际位置…';
  const edRow = el('div', '', 'row');
  const edSave = mkBtn('保存'), edDel = mkBtn('删除标记'), edHide = mkBtn('收起');
  edRow.append(edSave, edDel, edHide);
  editor.append(edTitle, edInput, edRow);
  // 更清楚的照片(晚到,不动正在核对的两版)
  const banner = el('div'); banner.id = 'extraBanner'; banner.hidden = true;
  const bannerBtn = mkBtn('查看');
  banner.append(label('收到缺损 D3 的更清晰照片(重拍)'), bannerBtn);
  const photoBox = el('div'); photoBox.id = 'extraPhoto'; photoBox.hidden = true;
  const photoImg = document.createElement('img');
  photoImg.alt = 'D3 重拍照片';
  const photoCap = el('div', '补充照片,不影响正在核对的前后两版', 'cap');
  const photoClose = mkBtn('收起');
  photoBox.append(photoImg, photoCap, photoClose);
  host.append(bar, panesRow, editor, banner, photoBox);
  hideDetailUi();

  function el(tag: string, text = '', cls = ''): HTMLElement {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function label(t: string) { return el('span', t); }
  function mkBtn(t: string) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = t;
    return b;
  }
  function hideDetailUi() {
    bar.style.display = 'none'; panesRow.style.display = 'none';
    placeholder.style.display = '';
  }
  function showDetailUi() {
    bar.style.display = ''; panesRow.style.display = '';
    placeholder.style.display = 'none';
  }

  // ---------- 渲染 ----------
  const queue: boolean[] = [false, false];
  function queueRender(i: 0 | 1) {
    if (queue[i]) return;
    queue[i] = true;
    requestAnimationFrame(() => { queue[i] = false; renderPane(i); });
  }
  function queueRenderAll() { queueRender(0); queueRender(1); }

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
    if (circlePreview) {
      out.push({
        id: '', kind: 'circle', x: circlePreview.x, y: circlePreview.y, r: circlePreview.r,
        color: '#f0c674', dashed: true, selected: false,
      });
    }
    return out;
  }

  function renderPane(i: 0 | 1) {
    if (!open) return;
    const pe = paneEls[i];
    const stats = panes[i].render(pe.ctx, manifest, versions[i], view, () => queueRender(i));
    renderedGen[i] = panes[i].gen;
    drawMarks(pe.ctx, view, marks());
    const vlabel = manifest.versions[versions[i]].label;
    pe.cov.textContent =
      stats.coverage === 'full' ? '' :
      stats.coverage === 'none' ? `此范围${vlabel}未拍到` :
      `部分范围${vlabel}未拍到(留空,不用邻段补)`;
    pe.tiles.className = 'tiles' + (stats.failed > 0 ? ' err' : '');
    pe.tiles.textContent =
      stats.pending > 0 ? `细图加载中… ${stats.pending}` :
      stats.failed > 0 ? `${stats.failed} 张加载失败` : '';
    if (stats.failed > 0 && !pe.head.querySelector('.retry')) {
      const b = mkBtn('重试');
      b.className = 'retry';
      b.onclick = () => { b.remove(); panes[i].retryFailed(() => queueRender(i)); queueRender(i); };
      pe.head.appendChild(b);
    }
    posLabel.textContent = `纸面 (${Math.round(view.cx)}, ${Math.round(view.cy)}) 比例 ${view.scale.toFixed(2)}:1`;
  }

  function resizePane(i: 0 | 1) {
    const pe = paneEls[i];
    const r = pe.wrap.getBoundingClientRect();
    pe.canvas.width = Math.max(50, Math.round(r.width));
    pe.canvas.height = Math.max(50, Math.round(r.height));
    queueRender(i);
  }
  new ResizeObserver(() => { resizePane(0); resizePane(1); }).observe(panesRow);

  // ---------- 视图操作(两格同步) ----------
  function bumpView() {
    panes[0].gen++; panes[1].gen++;
    queueRenderAll();
  }
  let drag: { x: number; y: number } | null = null;
  let circlePreview: { x: number; y: number; r: number } | null = null;
  let circleStart: { px: number; py: number } | null = null;

  paneEls.forEach((pe, i) => {
    const cv = pe.canvas;
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId);
      const r = cv.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      if (mode === 'point') {
        api.addAnnotationAt(i as 0 | 1, sx, sy, 'point');
        return;
      }
      if (mode === 'circle') {
        circleStart = { px: view.cx + (sx - cv.width / 2) / view.scale, py: view.cy + (sy - cv.height / 2) / view.scale };
        circlePreview = { x: circleStart.px, y: circleStart.py, r: 1 };
        return;
      }
      drag = { x: e.clientX, y: e.clientY };
    });
    cv.addEventListener('pointermove', e => {
      if (drag) {
        view.cx -= (e.clientX - drag.x) / view.scale;
        view.cy -= (e.clientY - drag.y) / view.scale;
        drag = { x: e.clientX, y: e.clientY };
        bumpView();
      } else if (circleStart && circlePreview) {
        const r = cv.getBoundingClientRect();
        const px = view.cx + (e.clientX - r.left - cv.width / 2) / view.scale;
        const py = view.cy + (e.clientY - r.top - cv.height / 2) / view.scale;
        circlePreview.r = Math.hypot(px - circleStart.px, py - circleStart.py);
        queueRenderAll();
      }
    });
    cv.addEventListener('pointerup', e => {
      if (circleStart && circlePreview) {
        const r = cv.getBoundingClientRect();
        const sx = e.clientX - r.left, sy = e.clientY - r.top;
        const rScreen = circlePreview.r * view.scale;
        circleStart = null; circlePreview = null;
        if (rScreen > 6) api.addAnnotationAt(i as 0 | 1, sx, sy, 'circle', rScreen * 2);
        queueRenderAll();
        return;
      }
      drag = null;
    });
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const sx = e.clientX - r.left, sy = e.clientY - r.top;
      const k = Math.exp(-e.deltaY * 0.0012);
      const ns = Math.min(4, Math.max(0.2, view.scale * k));
      const px = view.cx + (sx - cv.width / 2) / view.scale;
      const py = view.cy + (sy - cv.height / 2) / view.scale;
      view.cx = px - (sx - cv.width / 2) / ns;
      view.cy = py - (sy - cv.height / 2) / ns;
      view.scale = ns;
      bumpView();
    }, { passive: false });
  });

  function setMode(m: Mode) {
    mode = m;
    btnPan.classList.toggle('on', m === 'pan');
    btnPoint.classList.toggle('on', m === 'point');
    btnCircle.classList.toggle('on', m === 'circle');
    for (const pe of paneEls) pe.canvas.classList.toggle('mark', m !== 'pan');
  }
  btnPan.onclick = () => setMode('pan');
  btnPoint.onclick = () => setMode('point');
  btnCircle.onclick = () => setMode('circle');
  btnClose.onclick = () => api.close();
  setMode('pan');

  // ---------- 备注编辑器 ----------
  function refreshEditor() {
    const id = store.editing;
    const a = id ? store.annotations.find(v => v.id === id) : null;
    editor.hidden = !a;
    if (!a) return;
    edTitle.textContent = `标记 ${a.id}(${a.kind === 'point' ? '点记' : '圈选'},纸面 ${a.x}, ${a.y})`;
    if (edInput.dataset.for !== a.id) {
      edInput.value = store.draftOf(a);
      edInput.dataset.for = a.id;
    }
  }
  edInput.addEventListener('input', () => {
    if (store.editing) store.setDraft(store.editing, edInput.value);
  });
  edSave.onclick = () => { if (store.editing) store.save(store.editing); };
  edDel.onclick = () => { if (store.editing) store.remove(store.editing); };
  edHide.onclick = () => { store.editing = null; store.emit(); };
  store.subscribe(() => { refreshEditor(); if (open) queueRenderAll(); });

  // ---------- 更清楚的照片 ----------
  bannerBtn.onclick = () => api.showExtraPhoto();
  photoClose.onclick = () => { photoBox.hidden = true; };

  // ---------- API ----------
  const api: DetailApi = {
    openAt(x, y, focusId) {
      open = true;
      showDetailUi();
      view.cx = x; view.cy = y; view.scale = 1.2;
      bumpView();
      if (focusId && store.annotations.some(a => a.id === focusId)) {
        store.editing = focusId;
        store.emit();
      }
      // 补拍的更清楚照片晚到:只提示,不动正在核对的两版
      clearTimeout(bannerTimer);
      banner.hidden = true; photoBox.hidden = true;
      if (focusId === 'D3') {
        bannerTimer = window.setTimeout(() => { if (open) banner.hidden = false; }, 4000);
      }
    },
    close() {
      open = false;
      clearTimeout(bannerTimer);
      banner.hidden = true; photoBox.hidden = true;
      hideDetailUi();
    },
    isOpen: () => open,
    settled: () =>
      open &&
      renderedGen[0] === panes[0].gen && renderedGen[1] === panes[1].gen &&
      panes[0].stats.pending === 0 && panes[1].stats.pending === 0 &&
      panes[0].stats.failed === 0 && panes[1].stats.failed === 0,
    getView: () => ({ ...view }),
    paneVersions: () => [...versions],
    setPaneVersion(i, v) {
      versions[i] = v;
      paneEls[i].sel.value = v;
      panes[i].gen++;
      queueRender(i);
    },
    coverageNotes: () => paneEls.map(pe => pe.cov.textContent || null),
    tileStates: () => panes.map(p => ({ pending: p.stats.pending, failed: p.stats.failed })),
    retryFailed: () => panes.forEach((p, i) => p.retryFailed(() => queueRender(i as 0 | 1))),
    staleArrivals: () => panes[0].staleArrivals + panes[1].staleArrivals,
    addAnnotationAt(paneIdx, sx, sy, kind, rScreen = 0) {
      const cv = paneEls[paneIdx].canvas;
      const px = view.cx + (sx - cv.width / 2) / view.scale;
      const py = view.cy + (sy - cv.height / 2) / view.scale;
      // 圈选:rScreen 为屏幕直径(起止点距离),半径换算到纸面
      const r = kind === 'circle' ? rScreen / 2 / view.scale : 0;
      const a: Annotation = store.add(kind, px, py, r);
      return a.id;
    },
    bannerVisible: () => !banner.hidden,
    showExtraPhoto() {
      banner.hidden = true;
      photoBox.hidden = false;
      if (!photoImg.src) photoImg.src = 'data/extra/d3-photo.png'; // 点了才取
    },
    extraPhotoLoaded: () => !!photoImg.src && photoImg.complete && photoImg.naturalWidth > 0,
    probeSerial(x, y, v) {
      const i = versions.indexOf(v);
      if (i < 0) return null;
      const pe = paneEls[i];
      // 编号画在纸面 (x+40, y-30) 起,约 36×14 像素
      const cxp = x + 58, cyp = y - 23;
      const sx = (cxp - view.cx) * view.scale + pe.canvas.width / 2;
      const sy = (cyp - view.cy) * view.scale + pe.canvas.height / 2;
      const rw = Math.min(48, pe.canvas.width - Math.max(0, sx - 24));
      const rh = Math.min(24, pe.canvas.height - Math.max(0, sy - 12));
      if (rw <= 0 || rh <= 0) return { scale: view.scale, dark: 0, level: panes[i].stats.level };
      const data = pe.ctx.getImageData(Math.max(0, sx - 24), Math.max(0, sy - 12), rw, rh).data;
      let dark = 0;
      for (let p = 0; p < data.length; p += 4) {
        if (data[p] + data[p + 1] + data[p + 2] < 330) dark++;
      }
      return { scale: view.scale, dark, level: panes[i].stats.level };
    },
  };
  return api;
}
