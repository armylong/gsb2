// 所有 Chrome 场景共用的同一条坐标轨迹（坐标为热图像素，左上角原点）。
// 路径在 320×240 设计空间中定义，再按 field-model 的实际分辨率等比放大，
// 因此换数据分辨率时轨迹形状与动作落点不变。
// 分两段：
//   slow  —— 42ms/步、约 10 设计像素间距，依次经过冷区、接头、电机壳、功率芯片、角落冷区；
//   fling —— 9ms/步、3 设计像素间距的快速甩动，终点精确落在全精度场的全局最高点，
//            用于“快速拖完最后一个点后核对实际值”。
import { buildField, argmaxIndex, W, H } from '../tools/field-model.mjs';

const DESIGN_W = 320;
const DESIGN_H = 240;
const SX = W / DESIGN_W;
const SY = H / DESIGN_H;

const final = argmaxIndex(Float32Array.from(buildField()));

// 设计坐标 -> 全分辨率像素（四舍五入）
const dx = (x) => Math.round(x * SX);
const dy = (y) => Math.round(y * SY);

function interpDesignPath(designWaypoints, designSpacing, dt, phase) {
  const steps = [];
  for (let w = 0; w < designWaypoints.length - 1; w++) {
    const [x0, y0] = designWaypoints[w];
    const [x1, y1] = designWaypoints[w + 1];
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.round(dist / designSpacing));
    for (let i = 0; i <= n; i++) {
      if (w > 0 && i === 0) continue; // 相邻段接点不重复
      const k = i / n;
      steps.push({
        ix: dx(x0 + (x1 - x0) * k),
        iy: dy(y0 + (y1 - y0) * k),
        dt,
        phase,
      });
    }
  }
  return steps;
}

const SLOW_WAYPOINTS_DESIGN = [
  [20, 20],    // 起点：角落常温
  [51, 64],    // 全场最冷（风扇冷区）
  [72, 168],   // 接头热源 A
  [120, 150],
  [188, 132],  // 电机外壳大热源中心
  [246, 86],   // 功率芯片热点附近
  [285, 150],
  [300, 220],  // 右下角冷区
  [210, 205],
  [150, 170],  // 慢扫结束 / 甩动起点
];

const slow = interpDesignPath(SLOW_WAYPOINTS_DESIGN, 10, 42, 'slow');
// 甩动段终点直接用模型 argmax（与芯片热源中心一致），起点为放大后的慢扫终点
const fling = interpDesignPath(
  [[150, 170], [final.x / SX, final.y / SY]],
  3, 9, 'fling',
).map((s) => ({ ...s, ix: Math.round(s.ix), iy: Math.round(s.iy) }));
// interpDesignPath 已按设计坐标放大；上面终点用反算设计坐标再放大，确保与 final 完全一致：
fling[fling.length - 1].ix = final.x;
fling[fling.length - 1].iy = final.y;

export const TRAJECTORY = [...slow, ...fling];
export const TRAJECTORY_META = {
  width: W,
  height: H,
  designWidth: DESIGN_W,
  designHeight: DESIGN_H,
  scale: { x: SX, y: SY },
  final,
  slowSteps: slow.length,
  flingSteps: fling.length,
  totalSteps: TRAJECTORY.length,
  nominalDurationMs: TRAJECTORY.reduce((s, p) => s + p.dt, 0),
  slowWaypointsDesign: SLOW_WAYPOINTS_DESIGN,
};

function nearestIndex(targetX, targetY, phase) {
  let best = 0;
  let bestD = Infinity;
  TRAJECTORY.forEach((s, i) => {
    if (phase && s.phase !== phase) return;
    const d = (s.ix - targetX) ** 2 + (s.iy - targetY) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

// 鲁棒性场景的动作落点：单位切换放在电机中心附近的慢扫段；量程切换放在甩动约 40% 处。
export const ACTION_INDICES = {
  unitAt: nearestIndex(dx(188), dy(132), 'slow'),
  rangeAt: slow.length + Math.floor(fling.length * 0.4),
};
