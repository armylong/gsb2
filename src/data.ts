import type { Frame, Lane, Scenario } from './types'

// ─────────────────────────────────────────────────────────────
// 虚构样例数据：全部画面、位置、可见性均为课堂演练编造，不代表真实比赛。
// 坐标单位为沿跑道的米；每帧间隔 0.2 秒；棒长 0.5 米。
// ─────────────────────────────────────────────────────────────

function frame(
  index: number,
  t: number,
  incomingX: number,
  outgoingX: number,
  batonFront: number,
  grip: Frame['grip'],
  innerVisible: boolean,
  outerVisible: boolean,
  dropped = false,
  note?: string,
): Frame {
  return {
    id: `f${index}`,
    index,
    t,
    incomingX,
    outgoingX,
    batonFront,
    batonBack: Math.round((batonFront - 0.5) * 100) / 100,
    grip,
    dropped,
    visibility: { inner: innerVisible, outer: outerVisible },
    note,
  }
}

// ═══════════════ 场景 A：压线交接 ═══════════════

// A1 —— 争议主样例：松手帧区间横跨出口线；内侧被挡只看到“两人都碰着棒”
const laneA1: Lane = {
  id: 'A1',
  laneNo: 1,
  title: '压线交接 · 出口线上的松手',
  story:
    '交接区只有 15 米，接棒人启动偏晚。外侧观察员看到交棒人在出口线附近才松手；内侧视角恰被并道的其他队员挡住，只看到两人共同持棒。“已经交上了”与“还一起碰着棒”的说法都来自真实观察，分歧出在看不见的那 0.2 秒。',
  zone: { start: 10, end: 25, label: '15 米交接区' },
  attempts: [{ id: 'A1-1', frameRange: [0, 8], isRetry: false }],
  frames: [
    frame(0, 0.0, 15.0, 18.0, 15.6, 'incoming', true, true, false, '交棒人持棒逼近，接棒人在区内起跑准备'),
    frame(1, 0.2, 16.7, 19.0, 17.3, 'incoming', true, true),
    frame(2, 0.4, 18.4, 20.0, 19.0, 'incoming', true, true, false, '棒整体位于交接区深处'),
    frame(3, 0.6, 20.1, 21.0, 20.7, 'incoming', true, true),
    frame(4, 0.8, 21.8, 22.0, 22.4, 'incoming', true, true, false, '接棒人手臂后伸，即将接触'),
    frame(5, 1.0, 23.5, 23.0, 24.1, 'joint', true, true, false, '接棒人首次接触，两人共同持棒'),
    frame(6, 1.2, 24.4, 24.0, 24.9, 'joint', false, true, false, '内侧被并道队员挡住；两人仍共同持棒，棒端逼近出口线'),
    frame(7, 1.4, 25.3, 25.0, 25.4, 'outgoing', false, true, false, '可能的松手帧①：棒身跨出口线（24.9–25.4m，压线）'),
    frame(8, 1.6, 26.2, 26.0, 26.5, 'outgoing', true, true, false, '可能的松手帧②：棒整体越过出口线，接棒人独自持棒前冲'),
  ],
}

// A2 —— 对照样例：无争议的标准交接
const laneA2: Lane = {
  id: 'A2',
  laneNo: 2,
  title: '标准交接 · 区内完成（对照）',
  story:
    '同样的两名运动员、同样的节奏，这次接棒人提前启动，三个关键动作全部落在区域中央，两侧都没有遮挡，用作“无争议交接”的对照基准。',
  zone: { start: 10, end: 30, label: '20 米交接区' },
  attempts: [{ id: 'A2-1', frameRange: [0, 8], isRetry: false }],
  frames: [
    frame(0, 0.0, 7.0, 13.0, 7.6, 'incoming', true, true),
    frame(1, 0.2, 8.8, 14.1, 9.4, 'incoming', true, true),
    frame(2, 0.4, 10.6, 15.2, 11.2, 'incoming', true, true),
    frame(3, 0.6, 12.4, 16.3, 13.0, 'incoming', true, true, false, '首次接触前的伸手帧'),
    frame(4, 0.8, 14.2, 17.4, 14.8, 'joint', true, true, false, '首次接触，共同持棒'),
    frame(5, 1.0, 16.0, 18.5, 16.6, 'joint', true, true),
    frame(6, 1.2, 17.8, 19.6, 18.4, 'outgoing', true, true, false, '交棒人在区域中央完全松开'),
    frame(7, 1.4, 19.6, 20.7, 20.0, 'outgoing', true, true),
    frame(8, 1.6, 21.4, 21.8, 21.6, 'outgoing', true, true),
  ],
}

// ═══════════════ 场景 B：先接触后掉棒重交 ═══════════════

// B1 —— 第一次交接：接触后掉棒（共 5 帧，末帧棒落地）
const laneB1: Lane = {
  id: 'B1',
  laneNo: 1,
  title: '第一次交接 · 接触后掉棒',
  story:
    '接棒人手指只搭到棒尾，两人同时松手后棒落在交接区内。接触确实发生过，但没有形成稳定持棒——“交上了”的说法把“碰过”误当成了“接住”。按课堂规则，本次交接中断，拾棒后需在区内重交。',
  zone: { start: 8, end: 28, label: '20 米交接区' },
  attempts: [{ id: 'B1-1', frameRange: [0, 4], isRetry: false }],
  frames: [
    frame(0, 0.0, 10.0, 14.0, 10.6, 'incoming', true, true),
    frame(1, 0.2, 11.8, 15.0, 12.4, 'incoming', true, true),
    frame(2, 0.4, 13.6, 16.0, 14.2, 'joint', true, true, false, '接棒人首次接触，仅搭住棒尾'),
    frame(3, 0.6, 15.4, 17.0, 16.0, 'joint', true, true, false, '握棒不稳，两人都在调整手型'),
    frame(4, 0.8, 17.2, 18.0, 18.2, 'loose', true, true, true, '棒脱手落地，交接中断（仍在区内）'),
  ],
}

// B2 —— 拾棒后重交：区内完成，但内侧漏看松手帧
const laneB2: Lane = {
  id: 'B2',
  laneNo: 2,
  title: '拾棒重交 · 区内完成（仍有视角分歧）',
  story:
    '交棒人原地拾起棒后重新递棒，第二次交接完整落在区内。但内侧观察员所在位置被裁判旗挡住，没看到松手那一帧，仍按“两人共同持棒”上报；两侧记录再次冲突，这次可以靠人工观察补证解决。',
  zone: { start: 12, end: 34, label: '22 米交接区' },
  attempts: [{ id: 'B2-1', frameRange: [0, 8], isRetry: true }],
  frames: [
    frame(0, 0.0, 14.0, 18.0, 14.6, 'incoming', true, true, false, '拾棒后重新进入交接节奏'),
    frame(1, 0.2, 15.6, 19.0, 16.2, 'incoming', true, true),
    frame(2, 0.4, 17.2, 20.0, 17.8, 'incoming', true, true),
    frame(3, 0.6, 18.8, 21.0, 19.4, 'incoming', true, true),
    frame(4, 0.8, 20.4, 22.0, 21.0, 'joint', true, true, false, '重交首次接触'),
    frame(5, 1.0, 22.0, 23.0, 22.6, 'joint', false, true, false, '内侧被裁判旗挡住，仍共同持棒'),
    frame(6, 1.2, 23.6, 24.0, 24.2, 'outgoing', false, true, false, '内侧仍挡住；交棒人已完全松开'),
    frame(7, 1.4, 25.2, 25.0, 25.8, 'outgoing', true, true),
    frame(8, 1.6, 26.8, 26.0, 27.4, 'outgoing', true, true),
  ],
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'A',
    name: '场景 A · 压线交接',
    description: '一组刚好压在出口线上的交接，演示“已交上”与“共同持棒”两种说法的来源。',
    lanes: [laneA1, laneA2],
  },
  {
    id: 'B',
    name: '场景 B · 掉棒重交',
    description: '先接触后掉棒、拾起重交的完整过程，演示“碰过 ≠ 接住”与重交判定。',
    lanes: [laneB1, laneB2],
  },
]

export const DEFAULT_RULES = {
  requireFullRelease: true,
  strictLine: true,
  allowRetryAfterDrop: true,
}
