// demos/draw-common.js —— 两个 demo 共用的画布工具与材料图（本地 SVG）绘制
export async function loadImage(src) {
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = src;
  });
  return img;
}

export function drawSupports(ctx, W, H) {
  const y = H - 80;
  ctx.fillStyle = '#8a8f98';
  // 左右两个桌沿式支座
  ctx.fillRect(60, y, 60, H - y);
  ctx.fillRect(W - 120, y, 60, H - y);
  ctx.fillStyle = '#6d7278';
  ctx.fillRect(60, y, 60, 6);
  ctx.fillRect(W - 120, y, 60, 6);
  ctx.fillStyle = '#4a4f55';
  ctx.font = '13px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('支座', 90, H - 18);
  ctx.fillText('支座', W - 90, H - 18);
}

// 砝码：优先使用本地材料图 weight.svg，未就绪时用矢量兜底，保证阶段定格不依赖图片解码
export function drawWeight(ctx, img, x, y, size, label) {
  if (img && img.complete && img.naturalWidth) {
    ctx.drawImage(img, x - size / 2, y - size, size, size);
  } else {
    ctx.fillStyle = '#b05a2a';
    ctx.beginPath();
    ctx.roundRect(x - size * 0.32, y - size * 0.72, size * 0.64, size * 0.56);
    ctx.fill();
    ctx.fillStyle = '#7d3e1c';
    ctx.fillRect(x - size * 0.1, y - size * 0.92, size * 0.2, size * 0.22);
  }
  ctx.fillStyle = '#243042';
  ctx.font = 'bold 13px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, x, y - size - 8);
}

export function drawHud(ctx, W, title, loadKg, deflectionMm, critical) {
  ctx.fillStyle = '#243042';
  ctx.textAlign = 'left';
  ctx.font = 'bold 16px sans-serif';
  ctx.fillText(title, 24, 32);
  ctx.font = '14px sans-serif';
  ctx.fillStyle = '#55606e';
  ctx.fillText(`跨中荷载：${loadKg.toFixed(2)} kg`, 24, 56);
  ctx.fillText(`跨中挠度：${deflectionMm.toFixed(1)} mm`, 24, 78);
  if (critical) {
    ctx.fillStyle = '#b03a2e';
    ctx.fillText('⚠ 达到临界荷载，纸桥失稳', 24, 100);
  }
}

// 纸面填充：优先平铺材料纹理，否则用米白半透明填充
export function paintPaper(ctx, img, pathFn) {
  ctx.save();
  pathFn();
  if (img && img.complete && img.naturalWidth) {
    ctx.fillStyle = ctx.createPattern(img, 'repeat') || '#e8ddc4';
  } else {
    ctx.fillStyle = 'rgba(232, 221, 196, .9)';
  }
  ctx.fill();
  ctx.restore();
}
