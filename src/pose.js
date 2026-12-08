// 轻量姿势/取景分析：不依赖任何模型或网络。
// 对降采样帧做「深色主体 + 背景差分」得到人物包围盒，
// 再与全身引导框比较，输出可复查的对齐指标。摄像头与本地样片走同一条管线。

export const ANALYSIS_WIDTH = 96;
export const ANALYSIS_HEIGHT = 128; // 固定 3:4 虚拟取景，与舞台 cover 裁剪口径一致

// 全身引导框（归一化坐标，相对 3:4 取景）
export const GUIDE_BOX = { x: 0.27, y: 0.1, w: 0.46, h: 0.8 };
export const HEAD_CENTER_Y = 0.145;
export const HEAD_RADIUS = 0.075;

const STATUS_TEXT = {
  'no-person': '未检测到人物，请站到画面中',
  'too-far': '人物偏小，请靠近一些',
  'too-near': '人物偏大，请后退一点',
  offset: '请左右移动，站到中央引导框',
  adjust: '微调站位，让全身落入引导框',
  aligned: '对齐良好，保持这个距离',
};

export class FrameAnalyzer {
  constructor(width = ANALYSIS_WIDTH, height = ANALYSIS_HEIGHT) {
    this.width = width;
    this.height = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.bg = null; // 背景 EMA 灰度
    this.frameIndex = 0;
  }

  reset() {
    // 切换画面来源时调用：背景模型不能跨来源继承，
    // 否则新源的第一帧会被旧源背景判成全屏运动掩码。
    this.bg = null;
    this.frameIndex = 0;
  }

  // 按 CSS object-fit: cover 的同一口径做中心裁剪，再缩放到分析分辨率。
  drawSource(video) {
    const sw = video.videoWidth || 0;
    const sh = video.videoHeight || 0;
    if (!sw || !sh) return false;
    const targetAR = this.width / this.height;
    let sx = 0;
    let sy = 0;
    let cw = sw;
    let ch = sh;
    if (sw / sh > targetAR) {
      cw = sh * targetAR;
      sx = (sw - cw) / 2;
    } else {
      ch = sw / targetAR;
      sy = (sh - ch) / 2;
    }
    this.ctx.drawImage(video, sx, sy, cw, ch, 0, 0, this.width, this.height);
    return true;
  }

  analyze(video) {
    this.frameIndex++;
    if (!this.drawSource(video)) return null;
    const { data } = this.ctx.getImageData(0, 0, this.width, this.height);
    const W = this.width;
    const H = this.height;
    const gray = new Float32Array(W * H);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      // ITU-R BT.601 灰度
      gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }

    if (!this.bg) this.bg = Float32Array.from(gray);
    const bg = this.bg;

    const mask = new Uint8Array(W * H);
    let maskCount = 0;
    for (let p = 0; p < gray.length; p++) {
      const g = gray[p];
      const motion = Math.abs(g - bg[p]) > 22;
      const dark = g < 108; // 合成样片人物为深蓝剪影；真实场景下运动掩码兜底
      if (motion || dark) {
        mask[p] = 1;
        maskCount++;
      }
      // 慢速背景模型，避免站定后人物被背景吸收
      bg[p] = bg[p] * 0.94 + g * 0.06;
    }

    const density = maskCount / (W * H);
    if (maskCount < W * H * 0.012) {
      return this._result(null, density, 0);
    }

    // 行/列投影，找有足够像素的连续带，抑制零星噪点
    const rowCount = new Int32Array(H);
    const colCount = new Int32Array(W);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (mask[y * W + x]) {
          rowCount[y]++;
          colCount[x]++;
        }
      }
    }

    const rowBand = this._largestBand(rowCount, Math.max(4, W * 0.05));
    const colBand = this._largestBand(colCount, Math.max(4, H * 0.05));
    if (!rowBand || !colBand) return this._result(null, density, maskCount);

    // 在带内收紧到实际掩码边界
    let minX = W;
    let maxX = -1;
    let minY = H;
    let maxY = -1;
    for (let y = rowBand.start; y <= rowBand.end; y++) {
      for (let x = colBand.start; x <= colBand.end; x++) {
        if (mask[y * W + x]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0 || maxY < 0) return this._result(null, density, maskCount);

    const bbox = {
      x: minX / W,
      y: minY / H,
      w: (maxX - minX + 1) / W,
      h: (maxY - minY + 1) / H,
    };
    return this._result(bbox, density, maskCount);
  }

  _largestBand(counts, threshold) {
    let best = null;
    let cur = null;
    for (let i = 0; i < counts.length; i++) {
      if (counts[i] >= threshold) {
        if (!cur) cur = { start: i, end: i, sum: 0 };
        cur.end = i;
        cur.sum += counts[i];
      } else if (cur) {
        if (!best || cur.sum > best.sum) best = cur;
        cur = null;
      }
    }
    if (cur && (!best || cur.sum > best.sum)) best = cur;
    return best;
  }

  _result(bbox, density, maskCount) {
    if (!bbox) {
      return {
        ok: false,
        status: 'no-person',
        statusText: STATUS_TEXT['no-person'],
        score: 0,
        bbox: null,
        coverage: 0,
        cx: 0.5,
        top: 0,
        bottom: 0,
        density: Number(density.toFixed(3)),
        maskCount,
      };
    }
    const coverage = bbox.h;
    const cx = bbox.x + bbox.w / 2;
    const top = bbox.y;
    const bottom = bbox.y + bbox.h;

    // 各子项 0..1
    let sizeScore;
    if (coverage >= 0.7 && coverage <= 0.9) sizeScore = 1;
    else if (coverage < 0.7) sizeScore = Math.max(0, Math.min(1, (coverage - 0.32) / 0.38));
    else sizeScore = Math.max(0, Math.min(1, (0.98 - coverage) / 0.08));

    const centerScore = Math.max(0, 1 - Math.abs(cx - 0.5) / 0.18);
    const headScore = Math.max(0, 1 - Math.abs(top - 0.11) / 0.16);
    const footScore = Math.max(0, 1 - Math.abs(bottom - 0.9) / 0.14);
    const score = Math.round(
      (sizeScore * 0.45 + centerScore * 0.25 + headScore * 0.15 + footScore * 0.15) * 100,
    );

    let status;
    if (coverage < 0.55) status = 'too-far';
    else if (coverage > 0.94 || top < 0.03) status = 'too-near';
    else if (Math.abs(cx - 0.5) > 0.12) status = 'offset';
    else if (score >= 78) status = 'aligned';
    else status = 'adjust';

    return {
      ok: true,
      status,
      statusText: STATUS_TEXT[status],
      score,
      bbox: {
        x: Number(bbox.x.toFixed(3)),
        y: Number(bbox.y.toFixed(3)),
        w: Number(bbox.w.toFixed(3)),
        h: Number(bbox.h.toFixed(3)),
      },
      coverage: Number(coverage.toFixed(3)),
      cx: Number(cx.toFixed(3)),
      top: Number(top.toFixed(3)),
      bottom: Number(bottom.toFixed(3)),
      density: Number(density.toFixed(3)),
      maskCount,
    };
  }
}

export { STATUS_TEXT };
