// 共享 Canvas 渲染器：
//  - 每帧先画总览缩略图（永远在最底层，是细图失败时的兜底）
//  - 再按视口裁剪绘制已解码的分区图块（世界坐标锚定，天然不会错位覆盖）
//  - 选中分区高亮、缓存角标、失败图块占位提示
//  - 每帧把实际绘制的图块上报 metrics（“被使用图块”的唯一判定来源）

export function createRenderer(canvas, camera, metrics, world) {
  const ctx = canvas.getContext("2d", { alpha: false });

  const store = {
    overview: null,            // HTMLImageElement
    tiles: new Map(),         // tileId -> 已加载图块条目
    failures: new Map(),      // tileId -> 图块元数据（加载失败）
  };
  const ui = {
    selectedZone: null,       // zones 元数据
    detailEnabled: false,    // 缩放到足够级别后才显示细图层
    flashes: new Map(),       // tileId -> 缓存角标到期时间(performance.now)
  };

  let raf = 0;
  let lastT = performance.now();

  function syncBitmap() {
    const dpr = camera.dpr;
    const w = Math.max(1, Math.round(camera.cw * dpr));
    const h = Math.max(1, Math.round(camera.ch * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function frame(tms) {
    const dt = Math.min(100, tms - lastT);
    lastT = tms;
    metrics.frame(dt);
    camera.syncSize();
    syncBitmap();

    const dpr = camera.dpr;
    const { cw, ch } = camera;
    const b = camera.viewBounds();

    // 画布背景（视口外的留白）
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#20242c";
    ctx.fillRect(0, 0, cw, ch);

    // 进入世界坐标绘制
    ctx.setTransform(dpr * camera.k, 0, 0, dpr * camera.k, dpr * camera.ox, dpr * camera.oy);

    // 1) 总览缩略图：始终存在的底层
    if (store.overview && store.overview.complete && store.overview.naturalWidth) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(store.overview, 0, 0, world.width, world.height);
    } else {
      ctx.fillStyle = "#f6f1e4";
      ctx.fillRect(0, 0, world.width, world.height);
    }

    const margin = 2;
    const visible = (t) =>
      t.x + t.w > b.x0 - margin && t.x < b.x1 + margin &&
      t.y + t.h > b.y0 - margin && t.y < b.y1 + margin;

    // 2) 细图图块（仅在细节级别显示；视口裁剪）
    const drawn = [];
    if (ui.detailEnabled) {
      for (const e of store.tiles.values()) {
        if (e.status !== "ok" || !e.img || !visible(e)) continue;
        ctx.drawImage(e.img, e.x, e.y, e.w, e.h);
        drawn.push(e);
      }

      // 3) 失败图块：琥珀色虚线框（底层缩略图仍可见，即“用缩略继续找路”）；
      //    文字角标在屏幕空间绘制（见帧末），避免随缩放变大或定位到屏外
      for (const t of store.failures.values()) {
        if (!visible(t)) continue;
        ctx.save();
        ctx.lineWidth = 2.5 / camera.k;
        ctx.setLineDash([10 / camera.k, 7 / camera.k]);
        ctx.strokeStyle = "rgba(240,163,94,0.95)";
        ctx.strokeRect(t.x + 2, t.y + 2, t.w - 4, t.h - 4);
        ctx.restore();
      }
    }

    // 5) 选中分区高亮描边（世界坐标）
    if (ui.selectedZone) {
      const z = ui.selectedZone;
      ctx.save();
      ctx.lineWidth = 3.5 / camera.k;
      ctx.strokeStyle = z.accent;
      ctx.shadowColor = z.accent;
      ctx.shadowBlur = 18 / camera.k;
      ctx.strokeRect(z.x0 + 1.5, z.y0 + 1.5, z.x1 - z.x0 - 3, z.y1 - z.y0 - 3);
      ctx.restore();
    }

    // 6) 屏幕空间角标：固定字号，锚定图块可见区域左上角并夹在画布内
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textBaseline = "middle";
    const anchorScreen = (t) => {
      const vx0 = Math.max(t.x, b.x0);
      const vy0 = Math.max(t.y, b.y0);
      return { x: vx0 * camera.k + camera.ox, y: vy0 * camera.k + camera.oy };
    };
    const drawPill = (sx, sy, label, bg, fg, font) => {
      ctx.font = font;
      const tw = ctx.measureText(label).width;
      const bw = tw + 18;
      const bh = 24;
      const px = Math.max(8, Math.min(sx + 8, cw - bw - 8));
      const py = Math.max(8, Math.min(sy + 8, ch - bh - 8));
      ctx.fillStyle = bg;
      roundRect(px, py, bw, bh, 7);
      ctx.fill();
      ctx.fillStyle = fg;
      ctx.fillText(label, px + 9, py + bh / 2 + 0.5);
    };
    if (ui.detailEnabled) {
      for (const t of store.failures.values()) {
        if (!visible(t)) continue;
        const a = anchorScreen(t);
        drawPill(a.x, a.y, "细图缺失 · 缩略图兜底", "rgba(60,38,12,0.92)", "#ffd9a8",
          '600 13px "PingFang SC", sans-serif');
      }
      const nowPerf = performance.now();
      for (const [id, expire] of ui.flashes) {
        if (nowPerf > expire) { ui.flashes.delete(id); continue; }
        const e = store.tiles.get(id);
        if (!e || !visible(e)) continue;
        const a = anchorScreen(e);
        drawPill(a.x, a.y, "缓存", "rgba(12,43,30,0.92)", "#5be0a6",
          '700 12.5px "PingFang SC", sans-serif');
      }
    }

    // 上报“实际被使用”的图块（只有真正画进当前画面的才算）
    for (const e of drawn) metrics.noteTileDrawn(e.id, e.zone);

    raf = requestAnimationFrame(frame);
  }

  raf = requestAnimationFrame(frame);

  return {
    store, ui,
    setOverview(img) { store.overview = img; },
    setSelectedZone(z) { ui.selectedZone = z; },
    setDetailEnabled(v) { ui.detailEnabled = !!v; },
    flashTile(id, durationMs = 1600) {
      ui.flashes.set(id, performance.now() + durationMs);
    },
    destroy() { cancelAnimationFrame(raf); },
  };
}

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image decode failed"));
    img.src = url;
  });
}
