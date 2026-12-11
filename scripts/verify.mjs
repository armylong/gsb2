// One-shot verification: build both variants, serve, measure first-screen
// script bytes, and replay the slow-network answer path. Requires a server on
// the target port (npm run serve in another shell) unless --serve is passed.
//
// Usage: npm run verify            (expects http://127.0.0.1:4810 to be up)
//        node scripts/verify.mjs --serve

import { spawn } from 'node:child_process';

const serve = process.argv.includes('--serve');
let child = null;

if (serve) {
  child = spawn(process.execPath, ['scripts/server.mjs'], { stdio: 'inherit' });
  await new Promise((resolve) => setTimeout(resolve, 700));
}

function run(script, args = []) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [script, ...args], { stdio: 'inherit' });
    proc.on('exit', (code) => resolve(code ?? 1));
  });
}

const measureCode = await run('scripts/measure.mjs');
const scenarioCode = await run('scripts/scenario.mjs');

child?.kill();

if (measureCode === 0 && scenarioCode === 0) {
  console.log('\nverify PASS');
  process.exit(0);
}
console.log('\nverify FAIL');
process.exit(1);
