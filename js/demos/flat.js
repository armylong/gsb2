// demos/flat.js —— 示范一：平板纸桥（无筋）
// 力学行为（教学示意，非精确有限元）：薄板抗弯刚度小，挠度随荷载近似线性快速增长，
// 超过临界荷载后进入大变形下垂失稳。
import { drawSupports, drawWeight, drawHud, paintPaper, loadImage } from './draw-common.js';

export const id = 'demo/flat';
export const ariaLabel = '平板纸桥承压动画：砝码逐级加载，纸面逐渐下垂直至失稳';

export const stages = [
  { name: '空载就位', range: [0, 0.12] },
  { name: '轻度加载 · 弹性下弯', range: [0.12, 0.45] },
  { name: '接近临界 · 大变形', range: [0.45, 0.72] },
  { name: '跨中失稳 · 下垂', range: [0.72, 1] },
];

const MAX_LOAD = 1.2;      // kg，演示最大砝码
const CRITICAL = 0.62;     // kg，平板纸桥临界荷载（示意值）
const SAG_K = 150;         // 线性挠度系数（像素/kg）
const BUCKLE_K = 520;      // 超临界后的大变形系数

let textureImg, weightImg;
export async function prepare(assets) {
  [textureImg, weightImg] = await Promise.all([
    loadImage(assets['./assets/paper-texture.svg']),
    loadImage(assets['./assets/weight.svg']),
  ]);
}

function physics(progress) {
  const load = MAX_LOAD * progress;
  const linear = SAG_K * load;
  const over = Math.max(0, load - CRITICAL);
  const sag = linear + BUCKLE_K * over * over;
  return { load, sag, critical: load >= CRITICAL };
}

// 逐帧结构计算（教学化的简化梁模型）：沿桥长逐段积分弯矩与曲率。
// 平板桥只有一层薄板，单元数少；CPU 降速时这部分耗时线性放大，可用于帧等待对比。
const N_SEGMENTS = 40000;
export function computeWork(progress) {
  const { load } = physics(progress);
  let acc = 0;
  for (let i = 1; i <= N_SEGMENTS; i++) {
    const x = i / N_SEGMENTS;                 // 归一化桥长位置
    const bendingMoment = load * x * (1 - x); // 简支梁跨中集中荷载弯矩形状
    const curvature = bendingMoment / 0.08;   // 薄板抗弯刚度 EI 很小
    acc += Math.sqrt(curvature * curvature + 1e-9);
  }
  return acc;
}

export function draw(ctx, { W, H, progress }) {
  const { load, sag, critical } = physics(progress);
  const topY = H - 80;              // 支座顶面
  const leftX = 120, rightX = W - 120;
  const midX = W / 2;
  const thickness = 8;

  drawSupports(ctx, W, H);

  // 纸桥：用二次贝塞尔曲线画下垂的薄板，中心线从支座顶面向跨中下挠 sag
  const centerY = topY + sag;
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(leftX, topY);
    ctx.quadraticCurveTo(midX, centerY + thickness, rightX, topY);
    ctx.lineTo(rightX, topY + thickness);
    ctx.quadraticCurveTo(midX, centerY + thickness * 2.2, leftX, topY + thickness);
    ctx.closePath();
  };
  paintPaper(ctx, textureImg, path);
  ctx.strokeStyle = '#a8946a';
  ctx.lineWidth = 1.5;
  path();
  ctx.stroke();

  // 砝码跟随跨中下挠
  const weightSize = 54;
  drawWeight(ctx, weightImg, midX, centerY - 2, weightSize, `${load.toFixed(2)} kg`);

  drawHud(ctx, W, '平板纸桥（无筋）', load, sag * 0.5, critical);

  // 临界荷载参考线
  ctx.setLineDash([6, 6]);
  ctx.strokeStyle = 'rgba(176,58,46,.5)';
  ctx.beginPath();
  ctx.moveTo(leftX, topY - 40);
  ctx.lineTo(rightX, topY - 40);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#b03a2e';
  ctx.font = '12px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`临界荷载约 ${CRITICAL} kg`, rightX, topY - 46);
}

export const demoDef = { id, ariaLabel, stages, prepare, draw, computeWork };
