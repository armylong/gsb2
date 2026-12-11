// 生成复盘班次数据：每行 = 箱号|入垛时间ms|槽位|宽|高|深。
// 确定性 PRNG，同一份数据可重复生成，便于两个构建版本对比同一批箱子。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'data');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SHIFTS = [
  { shiftId: 'S20261212-A', boxes: 42000, gridW: 40, gridD: 40, seed: 11, spanMs: 8 * 3600_000, startedAt: '2026-12-12T06:00:00+08:00' },
  { shiftId: 'S20261211-B', boxes: 38000, gridW: 38, gridD: 38, seed: 23, spanMs: 8 * 3600_000, startedAt: '2026-12-11T18:00:00+08:00' },
  { shiftId: 'S20261212-DEMO', boxes: 5000, gridW: 20, gridD: 20, seed: 37, spanMs: 4 * 3600_000, startedAt: '2026-12-12T09:00:00+08:00' },
];

mkdirSync(outDir, { recursive: true });
const meta = { generatedAt: new Date().toISOString(), shifts: [] };

for (const s of SHIFTS) {
  const rand = mulberry32(s.seed);
  const slots = s.gridW * s.gridD;
  const lines = [`# ${s.gridW} ${s.gridD}`];
  for (let i = 0; i < s.boxes; i++) {
    const id = 'BX' + String(10_000_000 + s.seed * 100_000 + i);
    const time = Math.floor(rand() * s.spanMs);
    const slot = Math.floor(rand() * slots);
    const w = (0.6 + rand() * 1.4).toFixed(2);
    const h = (0.5 + rand() * 1.3).toFixed(2);
    const d = (0.6 + rand() * 1.4).toFixed(2);
    lines.push(`${id}|${time}|${slot}|${w}|${h}|${d}`);
  }
  const text = lines.join('\n') + '\n';
  const file = resolve(outDir, `${s.shiftId}.txt`);
  writeFileSync(file, text);
  meta.shifts.push({
    shiftId: s.shiftId,
    boxes: s.boxes,
    gridW: s.gridW,
    gridD: s.gridD,
    bytes: Buffer.byteLength(text),
    startedAt: s.startedAt,
  });
  console.log(`generated ${s.shiftId}: ${s.boxes} boxes, ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB`);
}

writeFileSync(resolve(outDir, 'meta.json'), JSON.stringify(meta, null, 2));
console.log('meta.json written');
