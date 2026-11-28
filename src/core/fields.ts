import type { BlockInfo, FieldDecor, FlowField } from './types';
import { length, rectContains } from './vec';
import type { Rect, Vec2 } from './vec';

/**
 * Three program-generated velocity pictures.
 *
 * Every field is analytic (no integration of real fluid), bounded inside the
 * scene extent, and has an explicit zero-flow region so the stream tracer's
 * stop reasons are visible and testable.
 */

const SCENE: Rect = { x0: -100, y0: -62.5, x1: 100, y1: 62.5 };

const VORTEX_CORE = 7.5;
const VORTEX_EYE = 3.8;

/**
 * Rankine-style vortex with a narrow closed-orbit band.
 *
 * The tangential ring gives a stable closed orbit between r=22 and r=46, so
 * starts there close after exactly one lap. Inside r=22 a gentle inward drift
 * makes the spiral approach the still eye and stop there; outside r=46 a weak
 * outward drift carries paths off the frame. All three stop reasons therefore
 * appear in one picture, and none of it simulates real water.
 */
function vortexSample(p: Vec2): Vec2 {
  const r = Math.hypot(p.x, p.y);
  if (r <= VORTEX_CORE) return { x: 0, y: 0 };
  const t = (r - VORTEX_CORE) / 18;
  const speed = 7.2 * t * Math.exp(1 - Math.min(t, 4));
  const tang = { x: -p.y / r, y: p.x / r };
  let radial = 0;
  const closedInner = 22;
  const closedOuter = 46;
  if (r < closedInner) {
    radial = -2.2 * ((closedInner - r) / (closedInner - VORTEX_CORE));
  } else if (r > closedOuter) {
    const out = (r - closedOuter) / 40;
    radial = 2.4 * out * out;
  }
  const rad = { x: p.x / r, y: p.y / r };
  return { x: tang.x * speed + rad.x * radial, y: tang.y * speed + rad.y * radial };
}

const vortexBlock = (p: Vec2): BlockInfo | null => {
  const r = Math.hypot(p.x, p.y);
  if (r <= VORTEX_CORE) {
    return {
      code: 'vortex-core',
      label: '旋涡中心',
      reason: `距中心 ${r.toFixed(1)} 单位, 在半径 ${VORTEX_CORE} 的静止眼内, 流速为零`,
    };
  }
  return null;
};

const CONFLUENCE_CENTER: Vec2 = { x: 8, y: 0 };
const CONFLUENCE_CORE = 6.5;

/** Two side inlets feeding a slow sink with a gentle roll around it. */
function confluenceSample(p: Vec2): Vec2 {
  const dx = CONFLUENCE_CENTER.x - p.x;
  const dy = CONFLUENCE_CENTER.y - p.y;
  const d = Math.hypot(dx, dy);
  if (d <= CONFLUENCE_CORE) return { x: 0, y: 0 };
  const t = (d - CONFLUENCE_CORE) / 34;
  // Peak speed a little away from the core, still strong at the inlets.
  const speed = Math.max(0.75, 5.2 * t * Math.exp(1 - Math.min(t, 1.6)));
  const ur = { x: dx / d, y: dy / d };
  // Rotate the inward direction by a radius-dependent angle so the two feed
  // streams visibly curl into the sink from opposite sides.
  const theta = 0.55 * Math.exp(-(d - CONFLUENCE_CORE) / 30);
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const vx = ur.x * cos - ur.y * sin;
  const vy = ur.x * sin + ur.y * cos;
  return { x: vx * speed, y: vy * speed };
}

const confluenceBlock = (p: Vec2): BlockInfo | null => {
  const r = Math.hypot(p.x - CONFLUENCE_CENTER.x, p.y - CONFLUENCE_CENTER.y);
  if (r <= CONFLUENCE_CORE) {
    return {
      code: 'confluence-core',
      label: '汇入核心',
      reason: `距汇入点 ${r.toFixed(1)} 单位, 在半径 ${CONFLUENCE_CORE} 的静止核心内, 流速为零`,
    };
  }
  return null;
};

const OBSTACLE_RADIUS = 16;
const OBSTACLE_CENTER: Vec2 = { x: 4, y: -2 };

/** Uniform stream past a solid circular island (potential flow solution). */
function obstacleSample(p: Vec2): Vec2 {
  const dx = p.x - OBSTACLE_CENTER.x;
  const dy = p.y - OBSTACLE_CENTER.y;
  const r = Math.hypot(dx, dy);
  if (r <= OBSTACLE_RADIUS) return { x: 0, y: 0 };
  const U = 3.4;
  const a2 = OBSTACLE_RADIUS * OBSTACLE_RADIUS;
  const r2 = r * r;
  const cos = dx / r;
  const sin = dy / r;
  // Cylinder in uniform flow: u_r = U(1 - a²/r²)cosθ, u_θ = -U(1 + a²/r²)sinθ
  const vx = U * (1 - (a2 / r2) * (cos * cos - sin * sin));
  const vy = -U * (a2 / r2) * (2 * cos * sin);
  // A small inward bias within a thin skin layer means a path that grazes the
  // island actually crosses the boundary and demonstrates the solid-area stop;
  // paths farther out still sweep cleanly around it.
  const skin = Math.exp(-(r - OBSTACLE_RADIUS) / 2.4);
  const inward = 2.4 * skin;
  return { x: vx - cos * inward, y: vy - sin * inward };
}

const obstacleBlock = (p: Vec2): BlockInfo | null => {
  const r = Math.hypot(p.x - OBSTACLE_CENTER.x, p.y - OBSTACLE_CENTER.y);
  if (r < OBSTACLE_RADIUS) {
    return {
      code: 'solid-area',
      label: '静止圆区',
      reason: `在半径 ${OBSTACLE_RADIUS} 的静止圆区内部, 流速为零, 水流只能绕过`,
    };
  }
  return null;
};

interface FieldSpec {
  id: FlowField['id'];
  title: string;
  kicker: string;
  description: string;
  hint: string;
  sample: (p: Vec2) => Vec2;
  block: (p: Vec2) => BlockInfo | null;
  landmark: FlowField['landmark'];
  decor: FieldDecor;
  swirl: 'clockwise' | 'counter-clockwise' | null;
  senseRadius: number;
}

const build = (spec: FieldSpec): FlowField => ({
  id: spec.id,
  title: spec.title,
  kicker: spec.kicker,
  description: spec.description,
  hint: spec.hint,
  extent: SCENE,
  sample: spec.sample,
  block: spec.block,
  landmark: spec.landmark,
  decor: spec.decor,
  swirlSense:
    spec.swirl === null
      ? () => null
      : (p) =>
          Math.hypot(p.x - spec.landmark.center.x, p.y - spec.landmark.center.y) >
          spec.landmark.radius * 0.8
            ? spec.swirl
            : null,
});

export const vortexField = build({
  id: 'vortex',
  title: '绕中心打转',
  kicker: '旋涡',
  description: '中心有一个明确的无流速眼, 外侧速度随半径先升后降, 同一半径上速度一致。',
  hint: '把起点放在不同半径上对比环流; 朝中心走会因无流速而停。',
  sample: vortexSample,
  block: vortexBlock,
  landmark: { kind: 'vortex', center: { x: 0, y: 0 }, radius: VORTEX_CORE, label: '旋涡眼' },
  decor: { kind: 'vortex', center: { x: 0, y: 0 }, coreRadius: VORTEX_CORE, eyeRadius: VORTEX_EYE },
  swirl: 'clockwise',
  senseRadius: VORTEX_CORE,
});

export const confluenceField = build({
  id: 'confluence',
  title: '从两侧汇入',
  kicker: '汇流',
  description: '两条来自左侧上下的水流在右中部汇合, 靠近核心有一点回转。',
  hint: '起点放在左侧两条支流上, 前进方向会先汇合再绕进核心。',
  sample: confluenceSample,
  block: confluenceBlock,
  landmark: { kind: 'inlets', center: CONFLUENCE_CENTER, radius: CONFLUENCE_CORE, label: '汇入点' },
  decor: {
    kind: 'confluence',
    center: CONFLUENCE_CENTER,
    coreRadius: CONFLUENCE_CORE,
    ports: [
      { x: -100, y: -34 },
      { x: -100, y: 34 },
    ],
  },
  swirl: 'counter-clockwise',
  senseRadius: CONFLUENCE_CORE,
});

export const obstacleField = build({
  id: 'obstacle',
  title: '绕静止圆区',
  kicker: '绕流',
  description: '从左向右的均匀来流遇到一块静止的圆形区域, 只能从两侧绕过去。',
  hint: '在圆区两侧放起点, 路径会贴着圆区转过去, 不能进入内部。',
  sample: obstacleSample,
  block: obstacleBlock,
  landmark: { kind: 'solid', center: OBSTACLE_CENTER, radius: OBSTACLE_RADIUS, label: '静止圆区' },
  decor: { kind: 'obstacle', center: OBSTACLE_CENTER, coreRadius: OBSTACLE_RADIUS, flowDir: { x: 1, y: 0 } },
  swirl: null,
  senseRadius: OBSTACLE_RADIUS,
});

export const FIELDS: FlowField[] = [vortexField, confluenceField, obstacleField];

export const fieldById = (id: string): FlowField => {
  const f = FIELDS.find((x) => x.id === id);
  if (!f) throw new Error(`unknown field ${id}`);
  return f;
};

export const SceneExtent = SCENE;
export const insideScene = (p: Vec2): boolean => rectContains(SCENE, p);

/** Peak synthetic speed, used for the colour legend and probe scaling. */
export const MAX_SPEED = 7.2;

/** Normalised speed 0..1 used by the heat tint and legend. */
export const speedFraction = (v: Vec2): number => {
  const s = length(v);
  return s <= 0 ? 0 : Math.min(1, s / MAX_SPEED);
};
