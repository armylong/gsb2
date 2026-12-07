import type { ClockDef, Prim, Pt } from './types';

// Both clocks share a 620 x 820 local design space so placement math is
// identical; their art, part positions and anchor locations differ.
export const CLOCK_W = 620;
export const CLOCK_H = 820;

const INK = '#2b2620';
const WOOD_DARK = '#4e2f12';
const WOOD = '#8a5a2b';
const WOOD_MID = '#a9712f';
const BRASS = '#c9a24b';
const BRASS_LIGHT = '#e3bd6e';
const DIAL = '#f6efdd';
const SERIF = 'Georgia, "Times New Roman", "Songti SC", serif';

/** Point at radius r, angle measured clockwise from 12 o'clock. */
function polar(cx: number, cy: number, r: number, deg: number): Pt {
  const a = (deg * Math.PI) / 180;
  return { x: cx + r * Math.sin(a), y: cy - r * Math.cos(a) };
}

function hand(
  cx: number,
  cy: number,
  deg: number,
  len: number,
  tail: number,
  stroke: string,
  sw: number,
  partId: string,
): Prim[] {
  const tip = polar(cx, cy, len, deg);
  const back = polar(cx, cy, tail, deg + 180);
  return [
    {
      kind: 'line', x1: back.x, y1: back.y, x2: tip.x, y2: tip.y,
      stroke, strokeWidth: sw, linecap: 'round', partId,
    },
  ];
}

/** 60 minute ticks; every 5th is a longer hour tick. */
function ticks(cx: number, cy: number, rOuter: number, partId: string): Prim[] {
  const out: Prim[] = [];
  for (let i = 0; i < 60; i++) {
    const hour = i % 5 === 0;
    const a = i * 6;
    const p1 = polar(cx, cy, rOuter - (hour ? 17 : 8), a);
    const p2 = polar(cx, cy, rOuter, a);
    out.push({
      kind: 'line', x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y,
      stroke: hour ? '#43361f' : '#7a6a48',
      strokeWidth: hour ? 3 : 1.4,
      linecap: 'round',
      partId,
    });
  }
  return out;
}

function numerals(cx: number, cy: number, r: number, size: number, partId: string): Prim[] {
  const out: Prim[] = [];
  for (let n = 1; n <= 12; n++) {
    const p = polar(cx, cy, r, n * 30);
    out.push({
      kind: 'text', x: p.x, y: p.y + size * 0.34, text: String(n),
      fontSize: size, fontWeight: 700, textAnchor: 'middle',
      fontFamily: SERIF, fill: '#3d3220', partId,
    });
  }
  return out;
}

function hitLine(x1: number, y1: number, x2: number, y2: number, sw: number): Prim {
  return { kind: 'line', x1, y1, x2, y2, stroke: 'transparent', strokeWidth: sw, linecap: 'round', hit: true };
}
function hitCircle(cx: number, cy: number, r: number): Prim {
  return { kind: 'circle', cx, cy, r, fill: 'transparent', hit: true };
}
function hitRing(cx: number, cy: number, r: number, sw: number): Prim {
  return { kind: 'circle', cx, cy, r, fill: 'none', stroke: 'transparent', strokeWidth: sw, hit: true };
}
function hitRect(x: number, y: number, width: number, height: number): Prim {
  return { kind: 'rect', x, y, width, height, fill: 'transparent', hit: true };
}

// ---------------------------------------------------------------------------
// Clock 1 — round brass wall clock with a pendulum compartment (10:10)
// ---------------------------------------------------------------------------

const A_CX = 310;
const A_CY = 290;

const clockA: ClockDef = {
  id: 'round-brass',
  name: '圆壳黄铜挂钟',
  tagline: '虚构钟型 A · 圆壳摆钟，零件沿中轴与表盘分布',
  cw: CLOCK_W,
  ch: CLOCK_H,
  prims: [
    // --- hanging ring + stem ---
    { kind: 'circle', cx: 310, cy: 27, r: 12, fill: 'none', stroke: BRASS, strokeWidth: 5, partId: 'hanger' },
    { kind: 'line', x1: 310, y1: 38, x2: 310, y2: 58, stroke: WOOD_DARK, strokeWidth: 8, linecap: 'round', partId: 'hanger' },

    // --- round wooden case + brass bezel ---
    { kind: 'circle', cx: A_CX, cy: A_CY, r: 236, fill: WOOD, stroke: WOOD_DARK, strokeWidth: 8, partId: 'case' },
    { kind: 'circle', cx: A_CX, cy: A_CY, r: 224, fill: 'none', stroke: '#6e4420', strokeWidth: 3, opacity: 0.6, partId: 'case' },
    { kind: 'circle', cx: A_CX, cy: A_CY, r: 216, fill: '#c08a44', stroke: '#6e4d1e', strokeWidth: 4, partId: 'case' },
    { kind: 'circle', cx: A_CX, cy: A_CY, r: 200, fill: 'none', stroke: '#e0bd76', strokeWidth: 2, opacity: 0.8, partId: 'case' },

    // --- dial ---
    { kind: 'circle', cx: A_CX, cy: A_CY, r: 196, fill: DIAL, stroke: '#a87c33', strokeWidth: 2.5, partId: 'dial' },
    ...ticks(A_CX, A_CY, 188, 'dial'),
    ...numerals(A_CX, A_CY, 158, 30, 'dial'),
    { kind: 'text', x: A_CX, y: 236, text: '精 工 挂 钟', fontSize: 15, fontWeight: 600, textAnchor: 'middle', letterSpacing: 4, fill: '#8a6a2f', partId: 'dial' },
    { kind: 'text', x: A_CX, y: 366, text: 'QUARTZ', fontSize: 12, fontWeight: 600, textAnchor: 'middle', letterSpacing: 3, fill: '#9a8455', partId: 'dial' },

    // --- twin winding holes ---
    { kind: 'circle', cx: 262, cy: 318, r: 9, fill: '#2e2113', stroke: BRASS, strokeWidth: 2, partId: 'winding-holes' },
    { kind: 'circle', cx: 358, cy: 318, r: 9, fill: '#2e2113', stroke: BRASS, strokeWidth: 2, partId: 'winding-holes' },
    { kind: 'circle', cx: 262, cy: 318, r: 2.6, fill: BRASS_LIGHT, partId: 'winding-holes' },
    { kind: 'circle', cx: 358, cy: 318, r: 2.6, fill: BRASS_LIGHT, partId: 'winding-holes' },

    // --- hands frozen at 10:10 (+37s) ---
    ...hand(A_CX, A_CY, 305, 118, 22, INK, 11, 'hour-hand'),
    ...hand(A_CX, A_CY, 60, 168, 26, INK, 6.5, 'minute-hand'),
    ...hand(A_CX, A_CY, 222, 178, 46, '#b3342a', 2.4, 'second-hand'),
    { kind: 'circle', cx: polar(A_CX, A_CY, 46, 42).x, cy: polar(A_CX, A_CY, 46, 42).y, r: 5.5, fill: '#b3342a', partId: 'second-hand' },
    { kind: 'circle', cx: A_CX, cy: A_CY, r: 13, fill: BRASS_LIGHT, stroke: WOOD_DARK, strokeWidth: 3 },
    { kind: 'circle', cx: A_CX, cy: A_CY, r: 4, fill: WOOD_DARK },

    // --- pendulum compartment ---
    { kind: 'rect', x: 282, y: 512, width: 56, height: 36, rx: 6, fill: '#6e4420', stroke: WOOD_DARK, strokeWidth: 3 },
    { kind: 'rect', x: 222, y: 536, width: 176, height: 250, rx: 70, fill: '#3a2c1c', stroke: WOOD_DARK, strokeWidth: 6, partId: 'pendulum-bob' },
    { kind: 'rect', x: 237, y: 551, width: 146, height: 220, rx: 56, fill: '#57432c', opacity: 0.85, partId: 'pendulum-bob' },
    { kind: 'line', x1: 310, y1: 550, x2: 310, y2: 700, stroke: '#d8b45f', strokeWidth: 5, linecap: 'round', partId: 'pendulum-bob' },
    { kind: 'circle', cx: 310, cy: 722, r: 44, fill: BRASS_LIGHT, stroke: '#7d5a22', strokeWidth: 4, partId: 'pendulum-bob' },
    { kind: 'circle', cx: 310, cy: 722, r: 30, fill: 'none', stroke: '#b98f3e', strokeWidth: 2, partId: 'pendulum-bob' },
    { kind: 'circle', cx: 295, cy: 707, r: 8, fill: '#f6e3b0', opacity: 0.75, partId: 'pendulum-bob' },

    // --- bottom finial ---
    { kind: 'circle', cx: 310, cy: 792, r: 15, fill: WOOD, stroke: WOOD_DARK, strokeWidth: 3 },
  ],
  parts: [
    { id: 'hanger', name: '悬挂吊环', anchor: { x: 310, y: 27 }, hit: hitCircle(310, 27, 22) },
    { id: 'case', name: '圆形木质钟壳', anchor: { x: 96, y: 252 }, hit: hitRing(A_CX, A_CY, 228, 34) },
    { id: 'dial', name: '表盘与刻度', anchor: { x: 310, y: 122 }, hit: hitCircle(A_CX, A_CY, 196) },
    { id: 'hour-hand', name: '时针', anchor: polar(A_CX, A_CY, 78, 305), hit: hitLine(polar(A_CX, A_CY, 10, 125).x, polar(A_CX, A_CY, 10, 125).y, polar(A_CX, A_CY, 118, 305).x, polar(A_CX, A_CY, 118, 305).y, 24) },
    { id: 'minute-hand', name: '分针', anchor: polar(A_CX, A_CY, 110, 60), hit: hitLine(polar(A_CX, A_CY, 10, 240).x, polar(A_CX, A_CY, 10, 240).y, polar(A_CX, A_CY, 168, 60).x, polar(A_CX, A_CY, 168, 60).y, 20) },
    { id: 'second-hand', name: '红色秒针', anchor: polar(A_CX, A_CY, 130, 222), hit: hitLine(polar(A_CX, A_CY, 46, 42).x, polar(A_CX, A_CY, 46, 42).y, polar(A_CX, A_CY, 178, 222).x, polar(A_CX, A_CY, 178, 222).y, 16) },
    { id: 'winding-holes', name: '双上弦孔', anchor: { x: 358, y: 318 }, hit: hitRect(246, 300, 128, 38) },
    {
      id: 'pendulum-bob', name: '黄铜摆锤', anchor: { x: 310, y: 722 },
      hit: [hitRect(222, 536, 176, 250), hitLine(310, 550, 310, 700, 22), hitCircle(310, 722, 52)],
    },
  ],
  annotations: [
    { id: 'a1', partId: 'hanger', title: '悬挂吊环', side: 'right', body: '顶部金属吊环固定在木榫上，挂钟依靠它悬于墙面挂钩；挂装后应轻拉确认承重可靠。' },
    { id: 'a2', partId: 'case', title: '圆形木质钟壳', side: 'left', body: '圆形实木外壳外包铜色饰圈，承托表盘与下方摆舱，也是整机的防尘骨架。' },
    { id: 'a3', partId: 'dial', title: '黄铜表盘与刻度', side: 'right', body: '泛黄表盘配阿拉伯数字时标，外圈六十格分钟刻度，以十二点方向为读时基准。' },
    { id: 'a4', partId: 'hour-hand', title: '时针', side: 'left', body: '短而粗的时针十二小时走一圈；本图定格在十点十分，时针位于十与十一之间。' },
    { id: 'a5', partId: 'minute-hand', title: '分针', side: 'right', body: '细长分针一小时走一圈；图中分针指向数字二，即十分钟位置。' },
    { id: 'a6', partId: 'second-hand', title: '红色秒针', side: 'left', body: '红色细秒针六十秒转一圈，尾部带圆形配重；图中约指向三十七秒处。' },
    { id: 'a7', partId: 'winding-holes', title: '双上弦孔', side: 'right', body: '表盘上的两个上弦孔分别给走时与报时发条上弦，需用专用钥匙交替旋紧。' },
    { id: 'a8', partId: 'pendulum-bob', title: '黄铜摆锤', side: 'left', body: '摆锤在玻璃摆舱内匀速摆动，是机械钟的计时基准；调节摆锤高低可校准走时快慢。' },
  ],
};

// ---------------------------------------------------------------------------
// Clock 2 — arched oak case wall clock, different arrangement (8:20)
// ---------------------------------------------------------------------------

const B_CX = 310;
const B_CY = 252;
const archPath = 'M 108 782 L 108 252 A 202 202 0 0 1 512 252 L 512 782 Z';
const innerArchPath = 'M 130 770 L 130 258 A 180 180 0 0 1 490 258 L 490 770 Z';

function column(x: number, partId: string): Prim[] {
  return [
    { kind: 'rect', x: x - 14, y: 700, width: 30, height: 72, rx: 4, fill: WOOD_DARK, stroke: '#3a220e', strokeWidth: 2, partId },
    { kind: 'rect', x: x - 10, y: 330, width: 22, height: 380, fill: WOOD_MID, stroke: '#6e4420', strokeWidth: 2, partId },
    { kind: 'rect', x: x - 18, y: 312, width: 38, height: 20, rx: 4, fill: WOOD, stroke: WOOD_DARK, strokeWidth: 2, partId },
    { kind: 'circle', cx: x, cy: 300, r: 12, fill: WOOD, stroke: WOOD_DARK, strokeWidth: 2, partId },
    { kind: 'line', x1: x - 4, y1: 345, x2: x - 4, y2: 690, stroke: '#7a5226', strokeWidth: 2, opacity: 0.5, partId },
  ];
}

const clockB: ClockDef = {
  id: 'arch-oak',
  name: '拱顶橡木挂钟',
  tagline: '虚构钟型 B · 拱顶木壳，表盘上移、摆舱居中',
  cw: CLOCK_W,
  ch: CLOCK_H,
  prims: [
    // --- hanger ---
    { kind: 'circle', cx: 310, cy: 26, r: 11, fill: 'none', stroke: WOOD_DARK, strokeWidth: 5, partId: 'hanger' },
    { kind: 'rect', x: 282, y: 36, width: 56, height: 16, rx: 4, fill: '#6e4420', stroke: WOOD_DARK, strokeWidth: 2, partId: 'hanger' },

    // --- arched oak case ---
    { kind: 'path', d: archPath, fill: '#96602f', stroke: WOOD_DARK, strokeWidth: 7, partId: 'case' },
    { kind: 'path', d: innerArchPath, fill: '#c08a4d', stroke: '#7a5226', strokeWidth: 3, partId: 'case' },
    { kind: 'path', d: 'M 150 300 L 150 420 M 470 300 L 470 420 M 150 700 L 150 760 M 470 700 L 470 760', stroke: '#7a5226', strokeWidth: 2, opacity: 0.4, fill: 'none', partId: 'case' },
    // crest rosette
    { kind: 'circle', cx: 310, cy: 60, r: 15, fill: WOOD, stroke: WOOD_DARK, strokeWidth: 3, partId: 'case' },
    { kind: 'circle', cx: 310, cy: 60, r: 6, fill: BRASS, partId: 'case' },
    // feet
    { kind: 'rect', x: 118, y: 780, width: 62, height: 20, rx: 7, fill: WOOD_DARK, partId: 'case' },
    { kind: 'rect', x: 440, y: 780, width: 62, height: 20, rx: 7, fill: WOOD_DARK, partId: 'case' },
    // nameplate
    { kind: 'rect', x: 246, y: 746, width: 128, height: 28, rx: 5, fill: BRASS_LIGHT, stroke: '#7d5a22', strokeWidth: 2, partId: 'case' },
    { kind: 'text', x: 310, y: 765, text: 'OAK · 1924', fontSize: 13, fontWeight: 700, textAnchor: 'middle', fontFamily: SERIF, fill: '#5e3a17', partId: 'case' },

    // --- dial (higher, inside the arch) ---
    { kind: 'circle', cx: B_CX, cy: B_CY, r: 150, fill: DIAL, stroke: '#8a6a2f', strokeWidth: 4, partId: 'dial' },
    ...ticks(B_CX, B_CY, 142, 'dial'),
    ...numerals(B_CX, B_CY, 122, 24, 'dial'),
    { kind: 'text', x: B_CX, y: 208, text: 'OAK CLOCK', fontSize: 13, fontWeight: 600, textAnchor: 'middle', letterSpacing: 3, fill: '#8a6a2f', partId: 'dial' },

    // --- winding hole between dial and pendulum compartment ---
    { kind: 'circle', cx: 310, cy: 414, r: 9, fill: '#2e2113', stroke: BRASS, strokeWidth: 2.5, partId: 'winding-hole' },
    { kind: 'circle', cx: 310, cy: 414, r: 2.6, fill: BRASS_LIGHT, partId: 'winding-hole' },

    // --- hands at 8:20 ---
    ...hand(B_CX, B_CY, 250, 96, 20, INK, 10, 'hour-hand'),
    ...hand(B_CX, B_CY, 120, 128, 24, INK, 6, 'minute-hand'),
    { kind: 'circle', cx: B_CX, cy: B_CY, r: 11, fill: BRASS_LIGHT, stroke: WOOD_DARK, strokeWidth: 3 },
    { kind: 'circle', cx: B_CX, cy: B_CY, r: 3.6, fill: WOOD_DARK },

    // --- side columns ---
    ...column(151, 'side-column'),
    ...column(469, 'side-column'),

    // --- pendulum compartment ---
    { kind: 'rect', x: 176, y: 438, width: 268, height: 300, rx: 20, fill: '#33261a', stroke: WOOD_DARK, strokeWidth: 5, partId: 'pendulum-bob' },
    { kind: 'rect', x: 192, y: 454, width: 236, height: 268, rx: 12, fill: '#54402a', opacity: 0.85, partId: 'pendulum-bob' },
    { kind: 'line', x1: 310, y1: 452, x2: 310, y2: 640, stroke: '#d8b45f', strokeWidth: 5, linecap: 'round', partId: 'pendulum-bob' },
    { kind: 'circle', cx: 310, cy: 668, r: 40, fill: BRASS_LIGHT, stroke: '#7d5a22', strokeWidth: 4, partId: 'pendulum-bob' },
    { kind: 'circle', cx: 310, cy: 668, r: 26, fill: 'none', stroke: '#b98f3e', strokeWidth: 2, partId: 'pendulum-bob' },
    { kind: 'circle', cx: 297, cy: 655, r: 7, fill: '#f6e3b0', opacity: 0.75, partId: 'pendulum-bob' },
  ],
  parts: [
    { id: 'hanger', name: '悬挂吊环', anchor: { x: 310, y: 26 }, hit: hitCircle(310, 26, 24) },
    { id: 'case', name: '拱形橡木外壳', anchor: { x: 118, y: 430 }, hit: { kind: 'path', d: archPath, fill: 'transparent', hit: true } },
    { id: 'dial', name: '表盘与刻度', anchor: { x: 310, y: 116 }, hit: hitCircle(B_CX, B_CY, 150) },
    { id: 'hour-hand', name: '时针', anchor: polar(B_CX, B_CY, 66, 250), hit: hitLine(polar(B_CX, B_CY, 10, 70).x, polar(B_CX, B_CY, 10, 70).y, polar(B_CX, B_CY, 96, 250).x, polar(B_CX, B_CY, 96, 250).y, 24) },
    { id: 'minute-hand', name: '分针', anchor: polar(B_CX, B_CY, 84, 120), hit: hitLine(polar(B_CX, B_CY, 10, 300).x, polar(B_CX, B_CY, 10, 300).y, polar(B_CX, B_CY, 128, 120).x, polar(B_CX, B_CY, 128, 120).y, 20) },
    { id: 'winding-hole', name: '上弦孔', anchor: { x: 310, y: 414 }, hit: hitCircle(310, 414, 15) },
    {
      id: 'side-column', name: '装饰立柱', anchor: { x: 469, y: 520 },
      hit: [hitRect(128, 288, 46, 490), hitRect(446, 288, 46, 490)],
    },
    {
      id: 'pendulum-bob', name: '摆杆与摆锤', anchor: { x: 310, y: 668 },
      hit: [hitRect(176, 438, 268, 300), hitLine(310, 452, 310, 640, 22), hitCircle(310, 668, 48)],
    },
  ],
  annotations: [
    { id: 'b1', partId: 'hanger', title: '悬挂吊环', side: 'right', body: '拱顶上方的金属吊环与背板相连，是整钟唯一的悬挂点，上墙前需确认挂钩与墙体承重。' },
    { id: 'b2', partId: 'case', title: '拱形橡木外壳', side: 'left', body: '拱顶造型的橡木箱体由整块板材拼合，内部容纳机芯，下方底座与脚座保证放置平稳。' },
    { id: 'b3', partId: 'dial', title: '表盘与刻度', side: 'right', body: '表盘上移至拱顶之内，阿拉伯数字时标配分钟刻度，深色指针在米白底上对比清晰。' },
    { id: 'b4', partId: 'hour-hand', title: '时针', side: 'left', body: '短粗时针指示小时；本图定格八点二十分，时针已走过八字、向九字方向移动约三分之一。' },
    { id: 'b5', partId: 'minute-hand', title: '分针', side: 'right', body: '较长的分针指示分钟；图中指向数字四，对应二十分钟，每格刻度为一分钟。' },
    { id: 'b6', partId: 'winding-hole', title: '上弦孔', side: 'left', body: '表盘与摆舱之间的圆形上弦孔，插入配套钥匙旋转即可给发条储能，通常每周上弦一次。' },
    { id: 'b7', partId: 'side-column', title: '车木装饰立柱', side: 'right', body: '箱体两侧的车木立柱带柱头与球饰，既强化拱顶轮廓，也加固外壳侧板。' },
    { id: 'b8', partId: 'pendulum-bob', title: '摆杆与摆锤', side: 'left', body: '居中摆舱内的黄铜摆锤以固定周期摆动，是走时基准；调整摆锤高度即可校准日差。' },
  ],
};

export const CLOCKS: ClockDef[] = [clockA, clockB];

export function getClock(id: string): ClockDef {
  return CLOCKS.find((c) => c.id === id) ?? CLOCKS[0];
}

export function partAnchor(clock: ClockDef, partId: string): Pt {
  return clock.parts.find((p) => p.id === partId)?.anchor ?? { x: clock.cw / 2, y: clock.ch / 2 };
}
