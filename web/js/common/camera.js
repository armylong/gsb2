// 相机：世界坐标 (W×H) 与画布 CSS 像素之间的变换。
// 变换约定：screen = world * k + (ox, oy)，(ox,oy) 是世界原点在画布中的位置。
// 所有交互均为真实 DOM 事件（滚轮 / 指针拖拽 / 点击），基准脚本用 Playwright 驱动同一套事件。

export const K_MIN = 0.32;
export const K_MAX = 6.0;

export class Camera {
  constructor(canvas, world) {
    this.canvas = canvas;
    this.world = world; // {width, height}
    this.cw = Math.max(1, canvas.clientWidth);
    this.ch = Math.max(1, canvas.clientHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.k = 1;
    this.ox = 0;
    this.oy = 0;
    this.onChange = null;   // 任何变换发生后回调（调度器据此刷新）
    this.onClick = null;   // 未发生拖拽的 pointerup，参数为画布内 CSS 坐标
    this._dragging = false;
    this._moved = false;
    this._pid = null;
    this._lastCX = 0;
    this._lastCY = 0;
    this._downCX = 0;
    this._downCY = 0;
    this._bind();
    this.fit();
  }

  syncSize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w > 0 && h > 0 && (w !== this.cw || h !== this.ch || dpr !== this.dpr)) {
      this.cw = w; this.ch = h; this.dpr = dpr;
      this.clamp();
      return true;
    }
    return false;
  }

  fit() {
    this.k = Math.min(this.cw / this.world.width, this.ch / this.world.height);
    this.ox = (this.cw - this.world.width * this.k) / 2;
    this.oy = (this.ch - this.world.height * this.k) / 2;
    this.clamp();
    this.emit();
  }

  clamp() {
    const ww = this.world.width * this.k;
    const wh = this.world.height * this.k;
    const slack = 96; // 允许世界边缘略微移出视口
    if (ww <= this.cw) this.ox = (this.cw - ww) / 2;
    else this.ox = Math.min(slack, Math.max(this.cw - ww - slack, this.ox));
    if (wh <= this.ch) this.oy = (this.ch - wh) / 2;
    else this.oy = Math.min(slack, Math.max(this.ch - wh - slack, this.oy));
  }

  emit() {
    if (typeof this.onChange === "function") this.onChange();
  }

  zoomAt(sx, sy, factor) {
    const wx = (sx - this.ox) / this.k;
    const wy = (sy - this.oy) / this.k;
    this.k = Math.min(K_MAX, Math.max(K_MIN, this.k * factor));
    this.ox = sx - wx * this.k;
    this.oy = sy - wy * this.k;
    this.clamp();
    this.emit();
  }

  panBy(dx, dy) {
    this.ox += dx;
    this.oy += dy;
    this.clamp();
    this.emit();
  }

  /** 直接把世界点 (wx,wy) 放到画布中心并设定缩放（供按钮/导航使用）。 */
  focusWorld(wx, wy, kTarget) {
    this.k = Math.min(K_MAX, Math.max(K_MIN, kTarget));
    this.ox = this.cw / 2 - wx * this.k;
    this.oy = this.ch / 2 - wy * this.k;
    this.clamp();
    this.emit();
  }

  worldToScreen(wx, wy) {
    return { x: wx * this.k + this.ox, y: wy * this.k + this.oy };
  }

  screenToWorld(sx, sy) {
    return { x: (sx - this.ox) / this.k, y: (sy - this.oy) / this.k };
  }

  viewBounds() {
    return {
      x0: (0 - this.ox) / this.k,
      y0: (0 - this.oy) / this.k,
      x1: (this.cw - this.ox) / this.k,
      y1: (this.ch - this.oy) / this.k,
    };
  }

  centerWorld() {
    return this.screenToWorld(this.cw / 2, this.ch / 2);
  }

  state() {
    return { k: this.k, ox: this.ox, oy: this.oy, cw: this.cw, ch: this.ch, dpr: this.dpr };
  }

  _canvasPoint(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, clientX: e.clientX, clientY: e.clientY };
  }

  _bind() {
    const c = this.canvas;
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      const p = this._canvasPoint(e);
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;          // 行模式滚轮
      if (e.deltaMode === 2) dy *= this.ch;     // 页模式
      const factor = Math.exp(-dy * 0.0016);    // 与基准脚本的 tick 换算一致
      this.zoomAt(p.x, p.y, factor);
    }, { passive: false });

    c.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      c.setPointerCapture(e.pointerId);
      this._dragging = true;
      this._moved = false;
      this._pid = e.pointerId;
      const p = this._canvasPoint(e);
      this._lastCX = p.clientX; this._lastCY = p.clientY;
      this._downCX = p.x; this._downCY = p.y;
      c.style.cursor = "grabbing";
    });

    c.addEventListener("pointermove", (e) => {
      if (!this._dragging || e.pointerId !== this._pid) return;
      const p = this._canvasPoint(e);
      const dx = p.clientX - this._lastCX;
      const dy = p.clientY - this._lastCY;
      this._lastCX = p.clientX; this._lastCY = p.clientY;
      if (Math.abs(p.x - this._downCX) + Math.abs(p.y - this._downCY) > 5) this._moved = true;
      if (dx || dy) this.panBy(dx, dy);
    });

    const end = (e) => {
      if (!this._dragging) return;
      this._dragging = false;
      this._pid = null;
      c.style.cursor = "grab";
      const p = this._canvasPoint(e);
      if (!this._moved && typeof this.onClick === "function") this.onClick(p.x, p.y);
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
  }
}
