/**
 * Local verification command: `npm run verify`.
 *
 * Prints, for every built-in sample (rectangular box and multi-edge box with
 * short edges), whether the generated mesh is closed, consistently oriented
 * and carries both lids plus their chamfer geometry; then feeds an over-sized
 * chamfer request and checks that it clamps instead of folding.
 *
 * Exit code: 0 when all checks pass, 1 otherwise. Add `--json` for a
 * machine-readable report.
 */

import { runAllChecks, runOversizedCheck } from './checks';
import { PRESETS } from '../core/presets';

function main(): number {
  const json = process.argv.includes('--json');
  const rows = runAllChecks();
  const pass = rows.every((r) => r.pass);

  if (json) {
    const report = {
      pass,
      presets: rows.map((r) => ({
        preset: r.preset,
        pass: r.pass,
        fit: r.fitLines,
        checks: r.checks.map((c) => ({ name: c.name, ok: c.ok, detail: c.detail })),
      })),
      oversized: PRESETS.map((p) => runOversizedCheck(p)),
    };
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('本地验证：凸轮廓拉伸盒 + 上下盖倒角');
    console.log('');
    for (const row of rows) {
      console.log(`▸ 样式 ${row.preset}`);
      for (const line of row.fitLines) console.log(`  ${line}`);
      for (const c of row.checks) {
        console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}：${c.detail}`);
      }
      console.log('');
    }
    const oversized = PRESETS.map((p) => runOversizedCheck(p));
    console.log('▸ 超宽倒角输入（4 倍长边宽度）');
    for (const o of oversized) {
      console.log(`  ${o.ok ? '✓' : '✗'} ${o.preset}：${o.message}`);
    }
    console.log('');
    console.log(pass && oversized.every((o) => o.ok) ? '全部通过。' : '存在失败项。');
  }
  return pass && PRESETS.map((p) => runOversizedCheck(p)).every((o) => o.ok) ? 0 : 1;
}

process.exit(main());
