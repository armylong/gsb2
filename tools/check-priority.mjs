#!/usr/bin/env node
/**
 * 优先级公平性检查：在慢网下比较“空闲”与“6 条预热同时占带宽”时，
 * 一条用户请求的完成时间。用于验证 server.js 的严格优先级调度，
 * 不依赖浏览器，可直接在本机重放。
 *
 *   node tools/check-priority.mjs
 */
const BASE = process.env.BASE_URL || 'http://127.0.0.1:48999';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (path, body) => fetch(BASE + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function measure({ prewarmCount }) {
  await post('/__net', { mode: 'slow' });
  await post('/__fault', { clear: true });

  let prewarm = [];
  if (prewarmCount > 0) {
    prewarm = Array.from({ length: prewarmCount }, () =>
      fetch(`${BASE}/docs/calibration/data.json`, { headers: { 'x-prewarm': '1' } })
        .then((r) => r.arrayBuffer())
        .catch(() => null));
    await sleep(350);
  }

  const t0 = Date.now();
  const user = await fetch(`${BASE}/docs/maintenance/data.json`).then((r) => r.arrayBuffer());
  const userMs = Date.now() - t0;
  const done = await Promise.all(prewarm);
  return {
    userMs,
    userBytes: user.byteLength,
    prewarmCount,
    prewarmOk: done.filter(Boolean).length,
  };
}

async function main() {
  const idle = await measure({ prewarmCount: 0 });
  const busy = await measure({ prewarmCount: 6 });
  const overhead = busy.userMs - idle.userMs;
  console.log(`空闲时用户请求: ${idle.userMs} ms（${idle.userBytes} B）`);
  console.log(`6 条预热并行时: ${busy.userMs} ms（${busy.userBytes} B），预热完成 ${busy.prewarmOk}/6`);
  console.log(`预热造成的用户额外延迟: ${overhead} ms`);
  console.log(overhead < 1000
    ? '结论：预热没有把用户请求挤到后面（严格优先级调度生效）。'
    : '结论：用户请求被预热明显拖慢，优先级调度失效。');
  await post('/__net', { mode: 'fast' });
  process.exitCode = overhead < 1000 ? 0 : 1;
}

main().catch((err) => { console.error(err); process.exit(1); });
