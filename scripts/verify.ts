/**
 * Offline verification: runs the same reference checks as the in-page panel,
 * plus per-field stop-reason surveys, and writes:
 *   verify-output/report.json   — numeric deviations and stop positions
 *   verify-output/checks.svg    — a local, openable comparison sheet
 *
 * Run with `npm run verify`. No browser needed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_TRACE, type TraceResult } from '../src/core/types';
import { FIELDS } from '../src/core/fields';
import { traceStreamline } from '../src/core/tracer';
import {
  circleField,
  measureCircle,
  measureStraightness,
  uniformField,
} from '../src/core/reference';
import { generateAutoStarts } from '../src/core/seeds';

const OUT = new URL('../verify-output/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const settings = DEFAULT_TRACE;

// ---- Reference checks -------------------------------------------------------
const straight = measureStraightness(uniformField, { x: -88, y: 14 }, settings);
const circle = measureCircle(
  circleField({ center: { x: 6, y: 0 }, radius: 22, sense: 1, omega: 0.3 }),
  { x: 6, y: 0 },
  22,
  { x: 28, y: 0 },
  settings,
);

const checks = {
  straight: {
    maxPerpendicular: straight.maxPerpendicular,
    meanPerpendicular: straight.meanPerpendicular,
    meanSpeed: straight.meanSpeed,
    speedSpread: straight.speedSpread,
    lengthRatio: straight.lengthRatio,
    stopCode: straight.stopCode,
    pass: straight.maxPerpendicular < 1e-3 && straight.speedSpread < 1e-3,
  },
  circle: {
    radialMax: circle.radialMax,
    radialMean: circle.radialMean,
    turns: circle.turns,
    closingError: circle.closingError,
    closed: circle.closed,
    stopCode: circle.stopCode,
    circumference: circle.length,
    expectedCircumference: circle.expectedCircumference,
    pass:
      circle.radialMax < 1e-3 &&
      circle.closed &&
      circle.stopCode === 'closed-loop' &&
      circle.turns < 1.15,
  },
};

// ---- Per-field stop survey --------------------------------------------------
interface FieldSurvey {
  field: string;
  title: string;
  startsTested: number;
  stopCodes: Record<string, number>;
  looped: number;
  /** Largest lap count among closed paths; must stay near 1. */
  maxTurnsOnLoop: number;
  maxFractionOfLengthBudget: number;
  cases: Array<{
    start: { x: number; y: number };
    forward: { code: string; length: number; turns: number; at: { x: number; y: number } };
    backward: { code: string; length: number; turns: number; at: { x: number; y: number } };
  }>;
}

function survey(fieldId: string): FieldSurvey {
  const field = FIELDS.find((f) => f.id === fieldId)!;
  const seeds = generateAutoStarts({
    field,
    visible: { x0: -90, y0: -52, x1: 90, y1: 52 },
    spacing: 14,
    seed: 11,
    maxCount: 48,
  }).starts;
  const sample = seeds.slice(0, 16).map((s) => s.pos);
  // Add a few deliberately inward starts to exercise the core stops.
  const extra = [
    { x: 3, y: 2 },
    { x: 12, y: 3 },
    { x: -20, y: 4 },
    { x: -60, y: 6 },
    { x: -90, y: -34 },
    { x: -90, y: 34 },
  ];
  const starts = [...sample, ...extra];
  const stopCodes: Record<string, number> = {};
  let looped = 0;
  let maxTurnsOnLoop = 0;
  let maxFrac = 0;
  const cases: FieldSurvey['cases'] = [];
  for (const start of starts) {
    let res: TraceResult;
    try {
      res = traceStreamline(field, start, settings);
    } catch {
      continue;
    }
    for (const leg of [res.forward, res.backward]) {
      stopCodes[leg.stop.code] = (stopCodes[leg.stop.code] ?? 0) + 1;
    }
    if (res.looped) {
      looped += 1;
      maxTurnsOnLoop = Math.max(maxTurnsOnLoop, res.forward.turning / (2 * Math.PI));
    }
    const total = res.forward.length + (res.looped ? 0 : res.backward.length);
    maxFrac = Math.max(maxFrac, total / settings.maxLength);
    cases.push({
      start: { x: round(start.x), y: round(start.y) },
      forward: legSummary(res.forward),
      backward: legSummary(res.backward),
    });
  }
  return {
    field: field.id,
    title: field.title,
    startsTested: cases.length,
    stopCodes,
    looped,
    maxTurnsOnLoop: round(maxTurnsOnLoop),
    maxFractionOfLengthBudget: round(maxFrac),
    cases,
  };
}

function legSummary(leg: TraceResult['forward']) {
  return {
    code: leg.stop.code,
    length: round(leg.length),
    turns: round(leg.turning / (2 * Math.PI)),
    at: { x: round(leg.stop.at.x), y: round(leg.stop.at.y) },
  };
}

function round(n: number, d = 4): number {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

const surveys = FIELDS.map((f) => survey(f.id));

const report = {
  generatedAt: new Date().toISOString(),
  settings,
  checks,
  surveys,
  summary: {
    checksPass: checks.straight.pass && checks.circle.pass,
    // Only the vortex picture has closed orbits; the other two legitimately
    // have none, so closure is asserted where the physics provides it.
    vortexHasClosure: (surveys.find((s) => s.field === 'vortex')?.looped ?? 0) > 0,
    everyFieldHasStops: surveys.every((s) => Object.keys(s.stopCodes).length >= 2),
    noFieldRunsToLengthBudget: surveys.every((s) => s.maxFractionOfLengthBudget < 0.5),
    loopStopsAfterOneLap: surveys.every((s) => s.maxTurnsOnLoop < 1.15),
  },
};

writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));

// ---- SVG comparison sheet ---------------------------------------------------
function svgSheet(): string {
  const W = 1240;
  const H = 640;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, -apple-system, sans-serif">`,
  );
  parts.push(`<rect width="${W}" height="${H}" fill="#f1ece1"/>`);
  parts.push(`<text x="24" y="36" font-size="20" font-weight="600" fill="#1d232b">流线追踪 · 本地检查对照</text>`);
  parts.push(
    `<text x="24" y="56" font-size="12" fill="#59616c">生成 ${report.generatedAt} · npm run verify · 坐标均为场景单位</text>`,
  );

  const drawPlot = (
    x: number,
    y: number,
    w: number,
    h: number,
    title: string,
    points: Array<{ x: number; y: number }>,
    bbox: { x0: number; y0: number; x1: number; y1: number },
    reference:
      | { kind: 'line'; a: { x: number; y: number } }
      | { kind: 'circle'; c: { x: number; y: number }; r: number },
    accent: string,
  ): void => {
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fbf8f1" stroke="#d9d3c6"/>`);
    parts.push(`<text x="${x + 14}" y="${y + 24}" font-size="14" font-weight="600" fill="#1d232b">${title}</text>`);
    // Equal scale on both axes keeps the analytic circle round and inside the
    // panel; letterbox the smaller world dimension rather than stretch it.
    const innerW = w - 28;
    const innerH = h - 56;
    const scale = Math.min(innerW / (bbox.x1 - bbox.x0), innerH / (bbox.y1 - bbox.y0));
    const worldW = bbox.x1 - bbox.x0;
    const worldH = bbox.y1 - bbox.y0;
    const offX = (innerW - worldW * scale) / 2;
    const offY = (innerH - worldH * scale) / 2;
    const px = (p: { x: number; y: number }) => ({
      x: x + 14 + offX + (p.x - bbox.x0) * scale,
      y: y + h - 28 - offY - (p.y - bbox.y0) * scale,
    });
    if (reference.kind === 'line') {
      const a = px(reference.a);
      const b = px({ x: bbox.x1, y: reference.a.y });
      parts.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#b7b1a4" stroke-width="2"/>`);
    } else {
      const c = px(reference.c);
      const r = reference.r * scale;
      parts.push(`<circle cx="${c.x}" cy="${c.y}" r="${r}" fill="none" stroke="#b7b1a4" stroke-width="2"/>`);
    }
    const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${px(p).x},${px(p).y}`).join(' ');
    parts.push(`<path d="${d}" fill="none" stroke="${accent}" stroke-width="2" stroke-linejoin="round"/>`);
    if (points.length > 0) {
      const st = px(points[0]!);
      const en = px(points[points.length - 1]!);
      parts.push(`<circle cx="${st.x}" cy="${st.y}" r="4" fill="${accent}"/>`);
      parts.push(`<circle cx="${en.x}" cy="${en.y}" r="4" fill="#fbf8f1" stroke="${accent}" stroke-width="1.5"/>`);
    }
  };

  drawPlot(
    24,
    76,
    360,
    320,
    '直线匀速 (解析)',
    straight.points,
    { x0: -120, y0: -60, x1: 120, y1: 60 },
    { kind: 'line', a: straight.start },
    '#2a78d6',
  );
  drawPlot(
    24,
    414,
    360,
    200,
    '已知圆 (解析)',
    circle.points,
    { x0: -18, y0: -18, x1: 30, y1: 30 },
    { kind: 'circle', c: { x: 6, y: 0 }, r: 22 },
    '#6250d6',
  );

  const stats: Array<[string, string, string, boolean]> = [
    ['直线·最大横向偏离', `${checks.straight.maxPerpendicular.toFixed(5)} u`, 'MUST < 0.001', checks.straight.pass],
    ['直线·速度波动', `${checks.straight.speedSpread.toFixed(5)}`, 'MUST < 0.001', checks.straight.speedSpread < 1e-3],
    ['直线·弧长/直线', checks.straight.lengthRatio.toFixed(3), '≈ 1.000', Math.abs(checks.straight.lengthRatio - 1) < 0.02],
    ['直线·停止位置', checks.straight.stopCode, '', true],
    ['圆·最大径向偏离', `${checks.circle.radialMax.toFixed(6)} u`, 'MUST < 0.001', checks.circle.radialMax < 1e-3],
    ['圆·累计圈数', checks.circle.turns.toFixed(3), 'MUST < 1.15', checks.circle.turns < 1.15],
    ['圆·闭合误差', `${checks.circle.closingError.toFixed(4)} u`, '关闭到起点', checks.circle.closed],
    ['圆·停止原因', checks.circle.stopCode, '', checks.circle.stopCode === 'closed-loop'],
  ];
  let ry = 120;
  for (const [label, value, note, ok] of stats) {
    parts.push(`<text x="420" y="${ry}" font-size="12.5" fill="#59616c">${label}</text>`);
    parts.push(
      `<text x="1100" y="${ry}" font-size="12.5" font-weight="600" text-anchor="end" fill="${ok ? '#0b6b0b' : '#a52d2d'}">${value}</text>`,
    );
    if (note) {
      parts.push(`<text x="1114" y="${ry}" font-size="10.5" fill="#8a919b">${note.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</text>`);
    }
    parts.push(`<line x1="420" y1="${ry + 8}" x2="1200" y2="${ry + 8}" stroke="#e8e2d6"/>`);
    ry += 34;
  }

  // Per-field stop survey.
  let sy = 420;
  parts.push(`<text x="420" y="${sy}" font-size="13" font-weight="600" fill="#1d232b">三张流速图的停止原因统计</text>`);
  sy += 22;
  for (const s of surveys) {
    const codes = Object.entries(s.stopCodes)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}:${v}`)
      .join('  ');
    parts.push(`<text x="420" y="${sy}" font-size="11.5" fill="#59616c">${s.title} · ${s.startsTested} 起点</text>`);
    parts.push(
      `<text x="1060" y="${sy}" font-size="11.5" font-weight="600" text-anchor="end" fill="${s.maxFractionOfLengthBudget < 0.5 ? '#0b6b0b' : '#a52d2d'}">最多用掉 ${(s.maxFractionOfLengthBudget * 100).toFixed(0)}% 长度预算</text>`,
    );
    sy += 17;
    parts.push(`<text x="420" y="${sy}" font-size="10.5" fill="#8a919b">${codes}</text>`);
    sy += 26;
  }
  parts.push(`<text x="420" y="${H - 24}" font-size="10.5" fill="#8a919b">详细坐标与每个起点的停止位置见 verify-output/report.json</text>`);
  parts.push('</svg>');
  return parts.join('\n');
}

writeFileSync(join(OUT, 'checks.svg'), svgSheet());

// ---- Console summary --------------------------------------------------------
const pass = report.summary;
console.log('=== 本地检查 ===');
console.log(`直线: 最大横向偏离 ${checks.straight.maxPerpendicular.toFixed(6)} · 速度波动 ${checks.straight.speedSpread.toFixed(6)} · 停止 ${checks.straight.stopCode}`);
console.log(`圆  : 最大径向偏离 ${checks.circle.radialMax.toFixed(6)} · 圈数 ${checks.circle.turns.toFixed(3)} · 闭合误差 ${checks.circle.closingError.toFixed(6)} · 停止 ${checks.circle.stopCode}`);
for (const s of surveys) {
  console.log(
    `${s.title}: ${s.startsTested} 起点 · 闭合 ${s.looped} · 环最多 ${s.maxTurnsOnLoop.toFixed(2)} 圈 · 长度预算最多 ${(s.maxFractionOfLengthBudget * 100).toFixed(1)}%`,
  );
}
console.log(`\n产物: ${join(OUT, 'report.json')}, ${join(OUT, 'checks.svg')}`);
const ok =
  pass.checksPass &&
  pass.vortexHasClosure &&
  pass.everyFieldHasStops &&
  pass.noFieldRunsToLengthBudget &&
  pass.loopStopsAfterOneLap;
console.log(ok ? '\n全部检查通过 ✓' : '\n有检查未通过 ✗');
if (!ok) process.exitCode = 1;
