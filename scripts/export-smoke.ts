/* Smoke test for layout + SVG export (run via esbuild bundle, see shell history). */
import { writeFileSync, mkdirSync } from 'node:fs';
import { CLOCKS } from '../src/clockData';
import { computeLayout } from '../src/layout';
import { buildExportSvg } from '../src/exportSvg';
import { gidOf } from '../src/types';
import type { AnnEdit } from '../src/types';

const OUT = '/tmp/clock-export';
mkdirSync(OUT, { recursive: true });

const sizes = [
  { key: 'large', w: 1280, h: 860 },
  { key: 'medium', w: 1080, h: 740 },
  { key: 'small', w: 900, h: 620 },
];

function baseEdits(clockId: string): Record<string, AnnEdit> {
  const clock = CLOCKS.find((c) => c.id === clockId)!;
  const edits: Record<string, AnnEdit> = {};
  for (const a of clock.annotations) {
    edits[gidOf(clock.id, a.id)] = { title: a.title, body: a.body, side: a.side };
  }
  return edits;
}

for (const clock of CLOCKS) {
  for (const s of sizes) {
    const edits = baseEdits(clock.id);
    const layout = computeLayout({
      W: s.w, H: s.h, clock, edits, anchors: {}, manualForSize: {},
      numberFor: (_cid, aid) => clock.annotations.findIndex((a) => a.id === aid) + 1,
    });
    const svg = buildExportSvg({ clock, layout });
    writeFileSync(`${OUT}/${clock.id}-${s.key}.svg`, svg);
    const ys = Object.values(layout.cards).map((c) => `${c.number}:y${Math.round(c.y)}/h${Math.round(c.h)}`);
    console.log(`[default] ${clock.id} ${s.key} warnings=${layout.warnings.length}`);
    console.log('   ', ys.join('  '));
    for (const w of layout.warnings) console.log('    !', w.text);
  }
}

// Scenario: pin two left-side cards at swapped heights to force a crossing and
// overlap-ish crowding; also balloon one body's length.
{
  const clock = CLOCKS[0];
  const edits = baseEdits(clock.id);
  const g4 = gidOf(clock.id, 'a4'); // 时针 left, anchor y~222
  const g8 = gidOf(clock.id, 'a8'); // 摆锤 left, anchor y 722
  edits[g4] = { ...edits[g4], body: '这是一段被显著加长的说明文字，用来验证字数变化后该侧卡片会重新换行、重新计算高度并重新排列，同时保持最小间隔，不会与相邻注释发生重叠。'.repeat(3) };
  // Pin #4 near the BOTTOM and #8 near the TOP -> order inversion => crossings.
  const manual = { [g4]: 600, [g8]: 120 };
  const layout = computeLayout({
    W: 1280, H: 860, clock, edits, anchors: {}, manualForSize: manual,
    numberFor: (_cid, aid) => clock.annotations.findIndex((a) => a.id === aid) + 1,
  });
  writeFileSync(`${OUT}/conflict-scenario.svg`, buildExportSvg({ clock, layout }));
  console.log('[conflict] warnings=', layout.warnings.length);
  for (const w of layout.warnings) console.log('   !', w.kind, w.ids.map((id) => layout.cards[id]?.number).join(','), '::', w.text);
}

// Scenario: per-size memory — same manual map keyed by size stays independent
// (App owns the map; here just confirm two size layouts differ and accept a
// manual top-y stored from a large layout).
{
  const clock = CLOCKS[1];
  const edits = baseEdits(clock.id);
  const g = gidOf(clock.id, 'b8');
  const large = computeLayout({ W: 1280, H: 860, clock, edits, anchors: {}, manualForSize: {}, numberFor: () => 8 });
  const y = Math.round(large.cards[g].y);
  const small = computeLayout({ W: 900, H: 620, clock, edits, anchors: {}, manualForSize: { [g]: y }, numberFor: () => 8 });
  console.log(`[memory] b8 large auto y=${y}; small with stored y=${small.cards[g].y} fixed=${small.cards[g].fixed}`);
}

console.log('SVG files written to', OUT);
