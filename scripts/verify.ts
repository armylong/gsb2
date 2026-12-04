// 命令行核算入口：运行内置自检并打印结果；失败时以非零码退出。
// 运行方式：npm run verify（经 esbuild 打包后由 node 执行，避免 TS 扩展解析问题）。
import { runSelfCheck, allPassed } from '../src/physics/selfcheck';
import { findBalanceAngle, analyze } from '../src/physics/solve';
import { presetDoubleSym } from '../src/physics/presets';

const results = runSelfCheck();
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(16)} ${r.name}`);
  console.log(`       ${r.detail}`);
}

// 额外打印偏重找平根角，供回归常量核对。
const s = presetDoubleSym.build();
s.frame.comOffset = { x: 10, y: 0 };
s.wire = { total: 80, leftLen: 40 };
const root = findBalanceAngle(s);
console.log(`\n[probe] offset=10u balance root = ${root === null ? 'null' : root.toFixed(4)} deg`);
if (root !== null) {
  const a = analyze({ ...s, frame: { ...s.frame, angleDeg: root } });
  console.log(`[probe] at root: verdict=${a.verdict} torque=${a.torque.toExponential(4)} T=(${a.tensions.L?.toFixed(4)}, ${a.tensions.R?.toFixed(4)})`);
}

const passed = allPassed(results);
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} checks passed`);
if (!passed) process.exit(1);
