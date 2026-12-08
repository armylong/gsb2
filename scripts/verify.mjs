/*
 * verify.mjs —— 交付前一键验证流水线
 *
 *   1. 同一源码构建 dist/root（base=/）与 dist/sub（base=/flora/）
 *   2. 生成 samples/broken-release 故意损坏样例（base=/archive/flora/ + 路径故障注入）
 *   3. 在三个端口分别以独立挂载启动生产产物（与真实部署一致，互不遮掩）
 *   4. 调用 check.mjs 在真实 Chromium 中跑全部场景并写 reports/
 *   5. 关闭服务，按「好版本全过 + 损坏样例被精确定位」决定退出码
 *
 * 用法：npm run verify
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite } from './build.mjs';
import { makeBrokenSample } from './make-broken.mjs';
import { createServer } from './serve.mjs';
import { runChecks, DEFAULT_TARGETS } from './check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SERVERS = [
  { id: 'good-root', dir: 'dist/root', mount: '/', port: 8788, probe: 'http://127.0.0.1:8788/' },
  { id: 'good-sub', dir: 'dist/sub', mount: '/flora/', port: 8789, probe: 'http://127.0.0.1:8789/flora/' },
  { id: 'broken-sub', dir: 'samples/broken-release', mount: '/archive/flora/', port: 8790, probe: 'http://127.0.0.1:8790/archive/flora/' }
];

async function waitReady(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (r.status === 200) return true;
      lastErr = new Error(`HTTP ${r.status}`);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`服务未就绪：${url}（${lastErr?.message || lastErr}）`);
}

async function main() {
  console.log('[verify] 1/4 构建好版本两种挂载产物…');
  const rootBuild = buildSite({ base: '/', outDir: path.join(ROOT, 'dist', 'root') });
  const subBuild = buildSite({ base: '/flora/', outDir: path.join(ROOT, 'dist', 'sub') });
  console.log(`[verify]   dist/root  base=${rootBuild.base}  ${rootBuild.pages.length} 页`);
  console.log(`[verify]   dist/sub   base=${subBuild.base}  ${subBuild.pages.length} 页`);

  console.log('[verify] 2/4 生成故意损坏样例…');
  const broken = makeBrokenSample();
  console.log(`[verify]   samples/broken-release 注入 ${broken.mutations.length} 处路径故障`);

  console.log('[verify] 3/4 启动三个独立挂载服务…');
  const servers = [];
  try {
    for (const s of SERVERS) {
      const created = await createServer({
        distDir: path.join(ROOT, s.dir),
        mount: s.mount,
        port: s.port,
        host: '127.0.0.1'
      });
      servers.push(created.server);
      console.log(`[verify]   ${s.id} → ${s.dir} 挂载 ${s.mount} @ ${created.address.port}`);
    }
    for (const s of SERVERS) await waitReady(s.probe);
    console.log('[verify]   三个服务均已就绪');

    console.log('[verify] 4/4 启动真实浏览器检查…');
    const { paths, goodOk, brokenOk, allOk, report } = await runChecks(DEFAULT_TARGETS, {
      command: 'npm run verify'
    });

    console.log('\n================ VERIFY  SUMMARY ================');
    for (const t of report.targets) {
      const passed = t.scenarios.filter((s) => s.status === 'pass').length;
      const diagnosed = t.scenarios.filter((s) => s.status === 'diagnosed').length;
      const failed = t.scenarios.filter((s) => s.status === 'fail').length;
      console.log(
        `  ${t.id.padEnd(12)} verdict=${t.verdict.padEnd(9)} scenarios pass=${passed} diagnosed=${diagnosed} fail=${failed} requests=${t.rows.length}`
      );
    }
    console.log('-------------------------------------------------');
    console.log(`  好版本两种挂载全部通过 : ${goodOk ? 'YES' : 'NO'}`);
    console.log(`  损坏样例错误路径已定位 : ${brokenOk ? 'YES' : 'NO'}`);
    console.log(`  报告: ${path.relative(ROOT, paths.mdPath)}`);
    console.log(`  诊断: ${path.relative(ROOT, paths.diagPath || paths.mdPath)}`);
    console.log(`  明细: ${path.relative(ROOT, paths.jsonPath)}`);
    console.log('=================================================\n');

    if (!allOk) {
      console.error('[verify] 验证未达标：请查看 reports/resource-report.md 中的失败断言与请求明细。');
      process.exitCode = 1;
    }
  } finally {
    for (const server of servers) await new Promise((r) => server.close(r));
  }
}

main().catch((e) => {
  console.error('[verify] 流水线异常：', e);
  process.exit(1);
});
