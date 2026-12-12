// 运行全部核对, 打印结构化结果, 任一失败则非零退出。
import { startServer, stopServer } from "./lib/env.mjs";
import { testColdStart } from "./tests/cold-start.mjs";
import { testRegistration } from "./tests/registration.mjs";
import { testArrivalIsolation } from "./tests/arrival-isolation.mjs";
import { testReviewPersistence } from "./tests/review-persistence.mjs";
import { testInteractionPerf } from "./tests/interaction-perf.mjs";

const tests = [
  testColdStart,
  testRegistration,
  testArrivalIsolation,
  testReviewPersistence,
  testInteractionPerf,
];

startServer();
await new Promise(r => setTimeout(r, 1200));

const results = [];
for (const t of tests) {
  const name = t.name;
  try {
    const r = await t();
    results.push(r);
    console.log(`\n${r.pass ? "PASS" : "FAIL"}  ${r.name}`);
    if (r.metrics) console.log(JSON.stringify(r.metrics, null, 2));
    if (r.error) console.log("  error:", JSON.stringify(r.error, null, 2));
  } catch (e) {
    results.push({ name, pass: false, error: { message: e.message, stack: e.stack } });
    console.log(`\nFAIL  ${name}\n  ${e.message}`);
    if (process.env.VERBOSE) console.log(e.stack);
  }
}
stopServer();

const passed = results.filter(r => r.pass).length;
console.log(`\n==== ${passed}/${results.length} 项核对通过 ====`);
process.exit(passed === results.length ? 0 : 1);
