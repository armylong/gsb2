// demos/corrugated.js —— 示范二：瓦楞纸桥（拱形加强）
// 与平板纸桥结构不同：纸面折成连续瓦楞并拱起，荷载沿纸面以压应力传向两侧支座；
// 抗弯刚度显著提高，临界荷载更高、同荷载下挠度约为平板的 1/4。
import { drawSupports, drawWeight, drawHud, paintPaper, loadImage } from './draw-common.js';

export const id = 'demo/corrugated';
export const ariaLabel = '瓦楞纸桥承压动画：拱形瓦楞结构逐级加载，变形较小且更晚失稳';

export const stages = [
  { name: '拱券就位', range: [0, 0.12] },
  { name: '轻度加载 · 应力分散', range: [0.12, 0.5] },
  { name: '高压承载 · 微挠', range: [0.5, 0.82] },
  { name: '拱脚外扩 · 临界失稳', range: [0.82, 1] },
];

const MAX_LOAD = 2.4;      // kg，演示最大砝码（比平板桥高）
const CRITICAL = 1.85;     // kg，瓦楞拱桥临界荷载（示意值）
const SAG_K = 38;          // 线性挠度系数（小得多）
const BUCKLE_K = 260;      // 超临界后拱脚外扩引发的变形

let textureImg, corrImg, weightImg;
export async function prepare(assets) {
  [textureImg, corrImg, weightImg] = await Promise.all([
    loadImage(assets['./assets/paper-texture.svg']),
    loadImage(assets['./assets/corrugation.svg']),
    loadImage(assets['./assets/weight.svg']),
  ]);
}

function physics(progress) {
  const load = MAX_LOAD * progress;
  const linear = SAG_K * load;
  const over = Math.max(0, load - CRITICAL);
  const sag = linear + BUCKLE_K * over * over;
  // 拱脚水平外扩量：仅在接近临界后明显
  const spread = 46 * Math.pow(Math.max(0, (load - CRITICAL * 0.7) / (MAX_LOAD - CRITICAL * 0.7)), 2);
  return { load, sag, spread, critical: load >= CRITICAL };
}

// 逐帧结构计算（教学化的拱-瓦楞组合模型）：
// 每个瓦楞折面都是一个计算单元（数量多于平板桥），且每单元要做一次拱推力迭代，
// 因此与平板桥形成结构性的负载差异，而不只是参数不同。
const N_FOLDS = 22000;
export function computeWork(progress) {
  const { load } = physics(progress);
  let thrust = load * 0.5;
  let acc = 0;
  for (let iter = 0; iter < 3; iter++) {
    for (let i = 1; i <= N_FOLDS; i++) {
      const x = i / N_FOLDS;
      const axial = thrust * Math.sin(Math.PI * x) + load * 0.5; // 沿纸面压应力
      const foldStiffness = 0.62 + 0.38 * Math.cos(2 * Math.PI * x * 8); // 折面等效刚度起伏
      acc += Math.sqrt(axial * axial + foldStiffness * foldStiffness);
    }
    thrust = load * (0.5 + 0.03 * iter); // 拱推力收敛迭代
  }
  return acc;
}

export function draw(ctx, { W, H, progress }) {
  const { load, sag, spread, critical } = physics(progress);
  const topY = H - 80;
  const leftX = 120, rightX = W - 120;
  const midX = W / 2;
  const archRise = 64;                 // 拱高
  const crownY = topY - archRise + sag;

  drawSupports(ctx, W, H);

  // 拱轴线：从拱脚（随外扩移动）到拱顶的两条对称贝塞尔
  const lx = leftX - spread * 0.4;
  const rx = rightX + spread * 0.4;

  // 瓦楞纹理带：沿拱轴画一条加厚带，内部用本地 corrugation.svg 平铺
  const bandPath = () => {
    ctx.beginPath();
    ctx.moveTo(lx, topY + 4);
    ctx.quadraticCurveTo(midX, crownY - 14, rx, topY + 4);
    ctx.lineTo(rx, topY + 22);
    ctx.quadraticCurveTo(midX, crownY + 12, lx, topY + 22);
    ctx.closePath();
  };
  paintPaper(ctx, corrImg || textureImg, bandPath);
  ctx.strokeStyle = '#8a6d3b';
  ctx.lineWidth = 1.4;
  bandPath();
  ctx.stroke();

  // 应力传递箭头：把跨中荷载分解传向两侧（教学示意）
  if (load > 0.05) {
    const alpha = Math.min(0.85, 0.25 + load / MAX_LOAD);
    ctx.strokeStyle = `rgba(31,111,139,${alpha})`;
    ctx.fillStyle = `rgba(31,111,139,${alpha})`;
    ctx.lineWidth = 2;
    [[midX - 90, crownY + 18, lx + 26, topY - 6],
     [midX + 90, crownY + 18, rx - 26, topY - 6]].forEach(([x1, y1, x2, y2]) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const ang = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 9 * Math.cos(ang - 0.45), y2 - 9 * Math.sin(ang - 0.45));
      ctx.lineTo(x2 - 9 * Math.cos(ang + 0.45), y2 - 9 * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fill();
    });
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('压应力沿纸面传向支座', midX, crownY + 52);
  }

  // 砝码压在拱顶
  drawWeight(ctx, weightImg, midX, crownY - 16, 54, `${load.toFixed(2)} kg`);

  drawHud(ctx, W, '瓦楞纸桥（拱形加强）', load, sag * 0.5, critical);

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
