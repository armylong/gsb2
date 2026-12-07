import type { RouteRecord } from '../types';

/**
 * 内置手记路线。
 * 坐标单位均为米：x = 东，y = 北；方位角 0°=北、顺时针。
 * 两条必带路线：
 *   1. loop-origin   从原点 (0,0) 出发、声称绕操场回到 (0,0)，记录画出差约 1.06 m；
 *      其中第 4 段相对转角 +90° 使累计方位走到 360°（跨过一整圈边界）。
 *   2. base-point    从非零坐标 (120,40) 出发，到指定基点 (160,60)，差约 1.21 m；
 *      末段把正北记作 360°（直接给角的跨圈写法），且混用绝对/相对两种录入。
 * 另附一条 missing-record，用于现场演示“任一段没录全，后续只显示可确定部分”。
 */

function loopOrigin(): RouteRecord {
  return {
    id: 'loop-origin',
    presetKey: 'loop-origin',
    name: '操场绕圈 · 原点闭合',
    story:
      '体育课步测：从操场边角原点出发，沿矩形步道走回原点。步数是课堂上口头记数的，' +
      '两段各少记了一步；最后一段转角链累计到 360°，纸上按记录画出来却与起点差了一截。',
    origin: { x: 0, y: 0 },
    target: { x: 0, y: 0 },
    initialBearing: 90,
    defaultPace: 0.75,
    segments: [
      { id: 'a1', name: '东直道', angleMode: 'absolute', angleInput: 90, steps: 96, pace: 0.75, locked: false },
      { id: 'a2', name: '南端直道', angleMode: 'relative', angleInput: 90, steps: 64, pace: 0.75, locked: false },
      { id: 'a3', name: '西直道·少记1步', angleMode: 'relative', angleInput: 90, steps: 95, pace: 0.75, locked: false },
      { id: 'a4', name: '北返转角段', angleMode: 'relative', angleInput: 90, steps: 32, pace: 0.75, locked: false },
      { id: 'a5', name: '北返末段·少记1步', angleMode: 'relative', angleInput: 0, steps: 31, pace: 0.75, locked: false },
    ],
  };
}

function basePoint(): RouteRecord {
  return {
    id: 'base-point',
    presetKey: 'base-point',
    name: '校园基点 · 非零坐标',
    story:
      '校园测量实习：从已知控制点 O(120, 40) 出发，沿林荫道、楼侧道走到指定基点 B(160, 60)。' +
      '朝向有的直接按罗盘方位给、有的从上一段转相对角；末段正北被记成 360°。' +
      '按手记位移累加，终点离基点还差一个小向量。',
    origin: { x: 120, y: 40 },
    target: { x: 160, y: 60 },
    initialBearing: 0,
    defaultPace: 0.75,
    segments: [
      { id: 'b1', name: '林荫道(东北)', angleMode: 'absolute', angleInput: 60, steps: 24, pace: 0.75, locked: false },
      { id: 'b2', name: '路口右转段', angleMode: 'relative', angleInput: 40, steps: 16, pace: 0.75, locked: false },
      { id: 'b3', name: '楼侧道(东南)', angleMode: 'absolute', angleInput: 140, steps: 12, pace: 0.75, locked: false },
      { id: 'b4', name: '切向基地段', angleMode: 'relative', angleInput: -110, steps: 20, pace: 0.75, locked: false },
      { id: 'b5', name: '基点前直段(记360°)', angleMode: 'absolute', angleInput: 360, steps: 8, pace: 0.75, locked: false },
    ],
  };
}

function missingRecord(): RouteRecord {
  const r = loopOrigin();
  return {
    ...r,
    id: 'missing-record',
    presetKey: 'missing-record',
    name: '缺录片段 · 截断演示',
    story:
      '同一条操场路线，但北返转角段的步数在记录本上是空的（鞋带你松了，停下处理后漏记）。' +
      '系统只能画出前 3 段可确定的部分；缺录段及其后各段不再定位，等补全后再参与合拢。',
    segments: r.segments.map((s) =>
      s.id === 'a4'
        ? { ...s, id: 'c4', name: '北返转角段·步数漏记', steps: null }
        : { ...s, id: s.id === 'a5' ? 'c5' : s.id },
    ),
  };
}

export const PRESET_FACTORIES: Record<string, () => RouteRecord> = {
  'loop-origin': loopOrigin,
  'base-point': basePoint,
  'missing-record': missingRecord,
};

export const PRESET_ORDER = ['loop-origin', 'base-point', 'missing-record'] as const;

/** 深拷贝一份内置路线（编辑、锁定都不污染原始工厂） */
export function cloneRoute(route: RouteRecord): RouteRecord {
  return {
    ...route,
    origin: { ...route.origin },
    target: { ...route.target },
    segments: route.segments.map((s) => ({ ...s })),
  };
}

export function createPresetRoutes(): RouteRecord[] {
  return PRESET_ORDER.map((key) => cloneRoute(PRESET_FACTORIES[key]()));
}

export function resetPreset(key: string): RouteRecord {
  const factory = PRESET_FACTORIES[key];
  if (!factory) throw new Error(`未知内置路线: ${key}`);
  return cloneRoute(factory());
}

let seq = 0;
/** 新增段的默认记录：相对直行、20 步、沿用路线默认步长 */
export function createSegmentId(): string {
  seq += 1;
  return `seg-${Date.now().toString(36)}-${seq}`;
}
