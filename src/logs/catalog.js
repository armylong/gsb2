// Deterministic fake greenhouse shade (遮阳) records.
//
// Every record carries two clocks:
//   occurredAt – when the operation really happened in the greenhouse script
//   expectedAt – when it should normally reach the browser (occurredAt + latency)
// Playback then delivers records on its own wall clock. A stall (slow download
// or slow execution, see src/app/stalls.js) pushes the real delivery of a whole
// batch past its expectedAt, which is exactly the "卡顿后才收到一批日志" case:
// the line is late, so arrival order no longer matches occurrence order and
// the viewer must place it by occurredAt.
//
// The round is pure data and seeded: same round number => same records, which
// is what "用同一操作回放" relies on.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const SOURCE_LABELS = {
  ui: '操作面板',
  script: '脚本任务',
  sensor: '棚内传感器',
  exporter: '日志导出',
};

export const STEP_LABELS = {
  'open.plan': '开合指令',
  'open.apply': '实际显示',
  'task.sync': '脚本任务: 状态同步',
  'task.verify': '脚本任务: 校验',
  'exporter.flush': '日志批量补发',
};

export function buildRound({ round = 1, baseEpoch = localMidnight(Date.now()), days = 1 } = {}) {
  const rand = mulberry32(((round * 2654435761) ^ 0x9e3779b9) >>> 0);
  const events = [];
  let seq = 0;
  const push = (e) => {
    events.push({
      id: `r${round}-${String(++seq).padStart(3, '0')}`,
      round,
      latencyMs: 120 + Math.floor(rand() * 260),
      ...e,
    });
  };

  const span = days * 24 * HOUR;
  const dayStart = baseEpoch;

  // Sensor noise through the day (still on the same occurrence clock).
  for (let t = 0; t < span; t += 10 * MINUTE) {
    const occurredAt = dayStart + t + Math.floor(rand() * 4000);
    push({
      kind: 'sensor',
      source: 'sensor',
      occurredAt,
      label: '棚温',
      value: 18 + Math.round(Math.sin((t / span) * Math.PI * 2) * 9 + rand() * 2),
      unit: '°C',
    });
  }

  // Scripted operations: 开合指令 -> 实际显示 -> 脚本任务.
  let cursor = dayStart + 5 * MINUTE;
  let open = false;
  let opIndex = 0;
  while (cursor < dayStart + span - 30 * MINUTE) {
    const decideAt = cursor + Math.floor(rand() * 6 * MINUTE);
    const applyDelay = 400 + Math.floor(rand() * 2600);
    const applying = !open;
    const opId = `op-r${round}-${++opIndex}`;
    push({
      kind: 'command',
      source: 'script',
      step: 'open.plan',
      opId,
      occurredAt: decideAt,
      label: applying ? '指令: 展开遮阳' : '指令: 收回遮阳',
      value: applying ? '展开' : '收回',
      shadeState: applying ? 'open' : 'close',
    });
    push({
      kind: 'display',
      source: 'ui',
      step: 'open.apply',
      opId,
      occurredAt: decideAt + applyDelay,
      label: '实际显示',
      value: applying ? '遮阳已展开' : '遮阳已收回',
      shadeState: applying ? 'open' : 'close',
    });
    push({
      kind: 'task',
      source: 'script',
      step: 'task.sync',
      opId,
      occurredAt: decideAt + applyDelay + 900,
      label: '脚本任务: 状态同步',
      value: 'ok',
    });
    if (rand() > 0.45) {
      push({
        kind: 'task',
        source: 'script',
        step: 'task.verify',
        opId,
        occurredAt: decideAt + applyDelay + 1800,
        label: '脚本任务: 校验',
        value: rand() > 0.82 ? 'warn' : 'ok',
      });
    }
    open = applying;
    cursor = decideAt + 12 * MINUTE + Math.floor(rand() * 5 * MINUTE);
  }

  events.sort((a, b) => a.occurredAt - b.occurredAt || a.id.localeCompare(b.id));
  return { round, baseEpoch, span, events };
}

export function expectedAt(event) {
  return event.occurredAt + (event.latencyMs || 0);
}

export function localMidnight(value = Date.now()) {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
