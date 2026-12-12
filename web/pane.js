// 单个校版面(左/右各一个 Pane)。
// 三层坐标:
//   artwork (图纸世界, 整数, ground truth)
//     -> native (扫描原图坐标, 经版本整数分数仿射)
//     -> screen (CSS 像素, 经视图 pan/zoom)
// Pane 永远以"图纸世界"作为共享参照, 因此两侧朝向/比例不同也能对位。

import { invArt, fwdNative, inCoverage } from "./xform.js";
import { TILE_STATE } from "./loader.js";

export class Pane {
  constructor(side, canvas, loader, manifest) {
    this.side = side;
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.loader = loader;
    this.manifest = manifest;
    this.meta = null;            // 当前钉住的版本
    this.versionId = null;
    // 视图: 屏幕 = (artwork - origin)*scale
    this.origin = { x: 0, y: 0 }; // 图纸坐标(浮点)
    this.scale = 0.05;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.pendingDraw = new Set();
    this.onSelect = null;        // (artX, artY, screenXY) => void
    this.markers = [];           // 复核圈点(图纸坐标)
    this.cursorArt = null;       // 联动十字的图纸坐标
    this.snappedMark = null;     // 吸附的定位点
    this.frameCount = 0;         // 每次实际重绘自增(性能埋点)
    this.lastDrawMs = 0;
    this.frameRequested = new Set(); // 单帧去重, 避免同瓦片重复请求
    this._resize();
  }

  setVersion(versionId) {
    this.versionId = versionId;
    this.meta = this.loader.metaById[versionId];
    this.loader.bumpGen();       // 作废所有在途请求
    this.scheduleDraw();
  }

  _resize() {
    const r = this.canvas.getBoundingClientRect();
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
  }

  resize() { this._resize(); this.scheduleDraw(); }

  fitOverview() {
    const aw = this.manifest.artwork.w, ah = this.manifest.artwork.h;
    this.scale = Math.min(this.w / aw, this.h / ah) * 0.96;
    this.origin = {
      x: (this.w / this.scale - aw) / 2,
      y: (this.h / this.scale - ah) / 2,
    };
    this.scheduleDraw();
  }

  // ---- 坐标换算 ----
  artToScreen(ax, ay) {
    return { x: (ax - this.origin.x) * this.scale,
             y: (ay - this.origin.y) * this.scale };
  }
  screenToArt(sx, sy) {
    return { x: sx / this.scale + this.origin.x,
             y: sy / this.scale + this.origin.y };
  }
  artToNative(ax, ay) { return fwdNative(this.meta, ax, ay); }
  nativeToArt(nx, ny) { return invArt(this.meta, nx, ny); }

  zoomAt(sx, sy, factor) {
    const before = this.screenToArt(sx, sy);
    this.scale = Math.max(1e-4, Math.min(40, this.scale * factor));
    const after = this.screenToArt(sx, sy);
    this.origin.x += before.x - after.x;
    this.origin.y += before.y - after.y;
    this.loader.bumpGen();
    this.scheduleDraw();
  }

  panBy(dxScreen, dyScreen) {
    this.origin.x -= dxScreen / this.scale;
    this.origin.y -= dyScreen / this.scale;
    this.loader.bumpGen();
    this.scheduleDraw();
  }

  // 联动: 两窗共享图纸世界, 直接镜像同一 artwork 视窗(origin/scale)。
  // 即使两版朝向/比例不同, 显示的图纸区域与定位标记屏幕位置仍一致。
  syncViewFrom(other) {
    this.origin.x = other.origin.x;
    this.origin.y = other.origin.y;
    this.scale = other.scale;
    this.loader.bumpGen();
    this.scheduleDraw();
  }

  scheduleDraw() {
    if (this._raf) return this._rafPromise;
    this._rafPromise = new Promise(resolve => {
      this._raf = requestAnimationFrame(() => {
        this._raf = 0;
        this.draw();
        this.frameCount++;
        this.lastDrawMs = performance.now();
        resolve();
      });
    });
    return this._rafPromise;
  }

  // ---- 选择的金字塔层 ----
  _pickLevel() {
    // 层 lv 的 1 个瓦片像素 = s 个 native 像素 = s 个图纸单位(仿射保比例)。
    // 当前视图下它在屏幕上占 s*scale 个 CSS 像素。选该值最接近 1 的层,
    // 即瓦片原生分辨率与显示分辨率最匹配, 避免放大了还停在粗层。
    let best = 0, bestDiff = Infinity;
    for (let lv = 0; lv < this.manifest.levels; lv++) {
      const s = this.manifest.scaleOfLevel[lv];
      const screenPxPerTilePx = s * this.scale;
      const diff = Math.abs(Math.log(screenPxPerTilePx));
      if (diff < bestDiff) { bestDiff = diff; best = lv; }
    }
    return best;
  }

  draw() {
    const ctx = this.ctx;
    this.frameRequested.clear();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    if (!this.meta) return;
    const level = this._pickLevel();
    const s = this.manifest.scaleOfLevel[level];
    // 视口对应的 native 范围
    const art0 = this.screenToArt(0, 0), art1 = this.screenToArt(this.w, this.h);
    const n0 = this.artToNative(art0.x, art0.y), n1 = this.artToNative(art1.x, art1.y);
    const nx0 = Math.max(0, Math.min(n0.x, n1.x)), nxx = Math.min(this.meta.nativeW, Math.max(n0.x, n1.x));
    const ny0 = Math.max(0, Math.min(n0.y, n1.y)), nyy = Math.min(this.meta.nativeH, Math.max(n0.y, n1.y));

    // 背景: 整体缺扫底
    ctx.fillStyle = "#ece8e1";
    ctx.fillRect(0, 0, this.w, this.h);

    const tx0 = Math.floor(nx0 / (256 * s)), tx1 = Math.floor(nxx / (256 * s));
    const ty0 = Math.floor(ny0 / (256 * s)), ty1 = Math.floor(nyy / (256 * s));
    const gen = this.loader.currentGen();

    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        this._drawTile(level, tx, ty, s, gen);
      }
    }

    this._drawCoverageHint(art0, art1);
    this._drawMarkers();
    this._drawCursor();
  }

  _drawTile(level, tx, ty, s, gen) {
    const ctx = this.ctx;
    const state = this.loader.tileState(this.versionId, level, tx, ty);
    // 瓦片四角 native -> art -> screen
    const nx = tx * 256 * s, ny = ty * 256 * s;
    const corners = [
      this.nativeToArt(nx, ny),
      this.nativeToArt(nx + 256 * s, ny),
      this.nativeToArt(nx + 256 * s, ny + 256 * s),
      this.nativeToArt(nx, ny + 256 * s),
    ];
    const scr = corners.map(p => this.artToScreen(p.x, p.y));
    const x0 = Math.min(...scr.map(p => p.x)), y0 = Math.min(...scr.map(p => p.y));
    const x1 = Math.max(...scr.map(p => p.x)), y1 = Math.max(...scr.map(p => p.y));

    if (state === TILE_STATE.MISSING) {
      this._hatch(x0, y0, x1 - x0, y1 - y0, "rgba(120,120,120,0.55)", "未扫到");
      return;
    }

    const drawImg = (img, srcFactor) => {
      // srcFactor: 来自更粗层时, 该粗层 1 像素 = srcFactor*s native
      ctx.save();
      ctx.imageSmoothingEnabled = level > 0 || srcFactor > 1;
      ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0);
      ctx.restore();
    };

    if (state === TILE_STATE.PENDING) {
      const fb = this.loader.fallbackLevel(this.versionId, level, tx, ty);
      if (fb) {
        const fbKey = `${fb.level},${fb.tx},${fb.ty}`;
        const cached = this.loader._cacheGet(this.versionId, fbKey);
        if (cached?.img) {
          drawImg(cached.img, fb.factor);
        } else if (!this.frameRequested.has(fbKey)) {
          // 同一帧内同瓦片只请求一次, 回来后整帧重绘(由 scheduleDraw 合帧)
          this.frameRequested.add(fbKey);
          this.loader.getTile(this.versionId, fb.level, fb.tx, fb.ty, gen)
            .then(r => {
              if (gen === this.loader.currentGen() && r.state === TILE_STATE.PRESENT)
                this.scheduleDraw();
            });
        }
      }
      this._drawOverPending(x0, y0, x1 - x0, y1 - y0);
      return;
    }

    // present: 异步取, 已缓存则同步画
    const key = `${level},${tx},${ty}`;
    const cached = this.loader._cacheGet(this.versionId, key);
    if (cached?.img) { drawImg(cached.img, 1); return; }
    if (!this.frameRequested.has(key)) {
      this.frameRequested.add(key);
      this.loader.getTile(this.versionId, level, tx, ty, gen).then(r => {
        if (gen !== this.loader.currentGen()) return; // 过期结果丢弃
        if (r.state === TILE_STATE.PRESENT) this.scheduleDraw();
      });
    }
  }

  _drawOverPending(x, y, w, h) {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = "rgba(70,99,140,0.18)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "rgba(70,99,140,0.5)";
    ctx.setLineDash([6, 5]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    if (w > 46 && h > 30) {
      ctx.fillStyle = "rgba(40,60,90,0.85)";
      ctx.font = "11px system-ui, sans-serif";
      ctx.fillText("细图未到", x + 4, y + 14);
    }
    ctx.restore();
  }

  _hatch(x, y, w, h, color, label) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = -h; i < w; i += 9) {
      ctx.moveTo(x + i, y);
      ctx.lineTo(x + i + h, y + h);
    }
    ctx.stroke();
    ctx.strokeStyle = "rgba(90,90,90,0.7)";
    ctx.strokeRect(x, y, w, h);
    if (w > 46 && h > 30) {
      ctx.fillStyle = "rgba(70,70,70,0.9)";
      ctx.font = "11px system-ui, sans-serif";
      ctx.fillText(label, x + 4, y + 14);
    }
    ctx.restore();
  }

  _drawCoverageHint(art0, art1) {
    // 覆盖区外的视口区域给整体提示(瓦片已画 hatch, 这里补边界)
    const ctx = this.ctx;
    const poly = this.meta.coverage;
    ctx.save();
    ctx.strokeStyle = "rgba(176,46,46,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    poly.forEach((p, i) => {
      const sc = this.artToScreen(p[0], p[1]);
      i ? ctx.lineTo(sc.x, sc.y) : ctx.moveTo(sc.x, sc.y);
    });
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  _drawMarkers() {
    const ctx = this.ctx;
    for (const mk of this.markers) {
      const sc = this.artToScreen(mk.x, mk.y);
      ctx.save();
      ctx.strokeStyle = mk.color || "#ff8a00";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, 12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(sc.x - 18, sc.y); ctx.lineTo(sc.x + 18, sc.y);
      ctx.moveTo(sc.x, sc.y - 18); ctx.lineTo(sc.x, sc.y + 18);
      ctx.stroke();
      ctx.restore();
    }
  }

  _drawCursor() {
    if (!this.cursorArt) return;
    const ctx = this.ctx;
    const sc = this.artToScreen(this.cursorArt.x, this.cursorArt.y);
    ctx.save();
    ctx.strokeStyle = "#d72f2f";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, sc.y); ctx.lineTo(this.w, sc.y);
    ctx.moveTo(sc.x, 0); ctx.lineTo(sc.x, this.h);
    ctx.stroke();
    ctx.setLineDash([]);
    // 中心实心框, 避免压到旁边细线时认不出
    ctx.fillStyle = "#d72f2f";
    ctx.fillRect(sc.x - 3, sc.y - 3, 6, 6);
    ctx.strokeStyle = "#fff";
    ctx.strokeRect(sc.x - 3.5, sc.y - 3.5, 7, 7);
    ctx.restore();
  }

  // ---- 读数 ----
  readoutAt(ax, ay) {
    const covered = inCoverage(this.meta, ax, ay);
    const nat = this.artToNative(ax, ay);
    const level = this._pickLevel();
    const s = this.manifest.scaleOfLevel[level];
    const tx = Math.floor(nat.x / (256 * s)), ty = Math.floor(nat.y / (256 * s));
    const tstate = this.loader.tileState(this.versionId, level, tx, ty);
    return {
      versionId: this.versionId,
      art: { x: Math.round(ax), y: Math.round(ay) },
      native: { x: Math.round(nat.x), y: Math.round(nat.y) },
      covered,
      tileState: covered ? tstate : TILE_STATE.MISSING,
      level, tx, ty,
    };
  }
}
