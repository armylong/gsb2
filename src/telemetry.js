// 轻量计时/可观测总线：页面内各阶段都在这里留事件，
// 真实 Chrome 测试通过 window.__mirrorLab 复查请求与首帧时间、工作计数。

const MAX_EVENTS = 1000;

const events = [];

export const registry = {
  // 摄像头请求与流计数（应用侧自管，测试还会用注入钩子交叉核对）
  cameraRequests: 0,
  cameraSuccess: 0,
  cameraErrors: 0,
  activeStreams: 0,
  peakActiveStreams: 0,
  liveTracks: 0,
  totalTracks: 0,
  // 对齐循环 / 舞台实例
  rafLoops: 0,
  rafLoopStarts: 0,
  rafLoopStops: 0,
  stagesAlive: 0,
  stageCreations: 0,
  alignmentTicks: 0,
  // 当前状态快照
  source: null, // 'camera' | 'sample' | null
  phase: 'idle',
  stageUid: null,
  lastAlignment: null,
  alignmentHistory: [],
};

let seq = 0;

export function mark(name, data = {}) {
  // 规范字段放在最后展开，避免调用方数据里的同名字段（如摄像头请求序号 seq）
  // 覆盖事件自身的单调序号，导致按 seq 边界复查事件时错位。
  const event = {
    ...data,
    seq: ++seq,
    name,
    t: Number(performance.now().toFixed(2)),
    wall: new Date().toISOString(),
  };
  events.push(event);
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  return event;
}

export function getEvents(name) {
  return name ? events.filter((e) => e.name === name) : events.slice();
}

export function lastEvent(name, afterSeq = 0) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.name === name && e.seq > afterSeq) return e;
  }
  return null;
}

export function snapshot() {
  return {
    registry: {
      ...registry,
      alignmentHistory: registry.alignmentHistory.slice(-30),
    },
    eventCount: events.length,
    lastEvents: events.slice(-12).map((e) => ({ seq: e.seq, name: e.name, t: e.t })),
  };
}

// 供测试/控制台使用的调试入口。
if (typeof window !== 'undefined') {
  window.__mirrorLab = {
    version: '1.0.0',
    events,
    registry,
    mark,
    getEvents,
    lastEvent,
    snapshot,
    reset() {
      events.length = 0;
      seq = 0;
      Object.assign(registry, {
        cameraRequests: 0,
        cameraSuccess: 0,
        cameraErrors: 0,
        activeStreams: 0,
        peakActiveStreams: 0,
        liveTracks: 0,
        totalTracks: 0,
        rafLoops: 0,
        rafLoopStarts: 0,
        rafLoopStops: 0,
        stagesAlive: 0,
        stageCreations: 0,
        alignmentTicks: 0,
        source: null,
        phase: 'idle',
        stageUid: null,
        lastAlignment: null,
        alignmentHistory: [],
      });
    },
  };
  mark('lab:ready', { href: location.href });
}
