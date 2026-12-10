/**
 * 一键构建全部六个对照场景：
 *   1) 构建第三方遗留包 @med/legacy-widget（生成带绝对路径 sources 的 map）；
 *   2) 按 scenarios/registry.ts 的 env 事实源生成各场景 .env（gitignore 已忽略 .env）；
 *   3) 逐场景调用本地 Vite（scenarios/<id>/vite.config.ts）；
 *   4) 场景 06 构建后执行映射隔离；
 *   5) 写出 reports/build-summary.json。
 *
 * 用法：
 *   tsx scripts/build-all.ts                 # 全部
 *   tsx scripts/build-all.ts --only 06-compliant
 *   tsx scripts/build-all.ts --skip-vendor
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, type ScenarioMeta } from '../scenarios/registry';
import { finalizeCompliantMaps } from '../tools/finalize-internal-maps';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const viteBin = path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
const vendorBuild = path.join(repoRoot, 'packages', 'legacy-med-widget', 'scripts', 'build.mjs');

function parseArgs(argv: string[]): { only?: string; skipVendor: boolean } {
  const onlyIdx = argv.indexOf('--only');
  return {
    only: onlyIdx >= 0 ? argv[onlyIdx + 1] : undefined,
    skipVendor: argv.includes('--skip-vendor'),
  };
}

function writeScenarioEnv(meta: ScenarioMeta): void {
  const envPath = path.join(repoRoot, meta.dir, '.env');
  const lines = [
    `# 由 scripts/build-all.ts 依据 scenarios/registry.ts 自动生成，请勿手改`,
    `# 场景 ${meta.id} · ${meta.title}`,
    ...Object.entries(meta.env).map(([k, v]) => `${k}=${v}`),
    '',
  ];
  fs.writeFileSync(envPath, lines.join('\n'));
}

function runNodeScript(scriptAbs: string, label: string): boolean {
  // eslint-disable-next-line no-console
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(process.execPath, [scriptAbs], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  return result.status === 0;
}

function runViteBuild(meta: ScenarioMeta): boolean {
  // eslint-disable-next-line no-console
  console.log(`\n=== 构建 ${meta.id}：${meta.title} ===`);
  const configAbs = path.join(repoRoot, meta.configPath);
  const result = spawnSync(process.execPath, [viteBin, 'build', '--config', configAbs], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  return result.status === 0;
}

function countFiles(dir: string): { files: number; maps: number; bytes: number } {
  if (!fs.existsSync(dir)) return { files: 0, maps: 0, bytes: 0 };
  let files = 0;
  let maps = 0;
  let bytes = 0;
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        files += 1;
        bytes += fs.statSync(full).size;
        if (entry.name.endsWith('.map')) maps += 1;
      }
    }
  };
  walk(dir);
  return { files, maps, bytes };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const targets = args.only ? SCENARIOS.filter((s) => s.id === args.only) : SCENARIOS;
  if (args.only && targets.length === 0) {
    throw new Error(`--only 指定了未知场景: ${args.only}`);
  }

  fs.mkdirSync(path.join(repoRoot, 'reports'), { recursive: true });

  if (!args.skipVendor && (!args.only || args.only === '04-dep-residual' || args.only === '06-compliant' || !args.only)) {
    const ok = runNodeScript(vendorBuild, '构建第三方遗留包 @med/legacy-widget');
    if (!ok) process.exit(1);
  }

  const summary: Array<{ id: string; title: string; ok: boolean; outputs?: ReturnType<typeof countFiles>; finalized?: unknown; error?: string }> = [];

  for (const meta of targets) {
    writeScenarioEnv(meta);
    const ok = runViteBuild(meta);
    if (!ok) {
      summary.push({ id: meta.id, title: meta.title, ok: false, error: 'vite build 失败' });
      writeSummary(summary);
      process.exit(1);
    }

    const outputs = countFiles(path.join(repoRoot, meta.distDir));
    let finalized: unknown;
    if (meta.id === '06-compliant') {
      finalized = finalizeCompliantMaps(meta.id);
    }
    summary.push({ id: meta.id, title: meta.title, ok: true, outputs, finalized });
  }

  writeSummary(summary);
  // eslint-disable-next-line no-console
  console.log('\n✅ 全部场景构建完成。下一步：');
  console.log('   npm run audit            # 静态 + 真实浏览器流量巡检（有风险时退出码 1）');
  console.log('   npm run dashboard        # 本地审计结果看板');
  console.log('   npm run verify:stack     # 合规版压缩堆栈 100% 还原校验');
}

function writeSummary(summary: unknown): void {
  fs.writeFileSync(
    path.join(repoRoot, 'reports', 'build-summary.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), scenarios: summary }, null, 2),
  );
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[build-all] 失败:', err);
  process.exit(1);
});
