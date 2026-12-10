#!/usr/bin/env node
/**
 * 泄漏审计命令行巡检：
 *   npm run audit -- --mode all                 # 全部场景：静态 + 真实 Chrome 流量（默认）
 *   npm run audit -- --mode static              # 仅静态产物（快速 CI 门禁）
 *   npm run audit -- --scenario 06-compliant    # 只审合规版（预期退出码 0）
 *   npm run audit -- --mode static --scenario 01-public-map --json
 *
 * 退出码：存在任意 medium 及以上风险 → 1；全部通过 → 0；用法/运行错误 → 2。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit } from './engine/auditor';
import { renderStaticReport } from './report-view';
import type { AuditMode } from './types';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface CliArgs {
  mode: AuditMode;
  scenarios: string[];
  json: boolean;
  noReport: boolean;
  out: string;
  htmlOut: string;
  help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    mode: 'all',
    scenarios: [],
    json: false,
    noReport: false,
    out: 'reports/audit-results.json',
    htmlOut: 'reports/audit-report.html',
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--no-report') args.noReport = true;
    else if (arg === '--mode') args.mode = (argv[++i] as AuditMode) ?? 'all';
    else if (arg === '--scenario') {
      const value = argv[++i] ?? '';
      args.scenarios.push(...value.split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg === '--out') args.out = argv[++i] ?? args.out;
    else if (arg === '--html-out') args.htmlOut = argv[++i] ?? args.htmlOut;
    else {
      console.error(`未知参数: ${arg}`);
      args.help = true;
      process.exitCode = 2;
    }
  }
  if (!['static', 'live', 'all'].includes(args.mode)) {
    console.error(`--mode 必须是 static | live | all，收到: ${args.mode}`);
    process.exit(2);
  }
  return args;
}

function printHelp(): void {
  console.log(`
医疗器械售后前端 · 源码/配置泄漏审计 CLI

用法:
  tsx audit/cli.ts [选项]

选项:
  --mode <static|live|all>   审计方式（默认 all）
                             static = 仅扫描 dist 产物静态文件
                             live   = 启动本机 Chrome 采集真实网络流量
                             all    = 两者都做
  --scenario <id>            只审指定场景，可逗号分隔或多次传入
                             01-public-map | 02-inline-map | 03-header-map |
                             04-dep-residual | 05-env-leak | 06-compliant
  --json                     仅向 stdout 输出 JSON 结果
  --out <path>               JSON 报告路径（默认 reports/audit-results.json）
  --html-out <path>          HTML 报告路径（默认 reports/audit-report.html）
  --no-report                不写报告文件
  -h, --help                 查看帮助

退出码: 0 = 无中危及以上风险；1 = 发现风险；2 = 用法/运行错误
`);
}

function printHumanReport(report: Awaited<ReturnType<typeof runAudit>>): void {
  const line = '─'.repeat(92);
  console.log('\n' + '='.repeat(92));
  console.log(' 医疗器械售后前端 · 泄漏巡检结果'.padEnd(0));
  console.log(` 生成时间 ${report.generatedAt} · 模式 ${report.mode} · 仓库 ${report.repoRoot}`);
  console.log('='.repeat(92));
  console.log(
    ` 场景总数 ${report.totals.scenarios} · 通过 ${report.totals.pass} · 风险 ${report.totals.fail}` +
      ` · 严重 ${report.totals.critical} · 高危 ${report.totals.high} · 中危 ${report.totals.medium}`,
  );
  console.log(line);
  for (const s of report.results) {
    const tag = s.status === 'pass' ? 'PASS' : s.status === 'error' ? 'ERROR' : 'FAIL';
    console.log(
      `  [${tag.padEnd(5)}] ${s.scenarioId.padEnd(16)} ${s.scenarioTitle}` +
        `  findings=${String(s.findings.length).padStart(2)}` +
        `  c/h/m=${s.counts.critical}/${s.counts.high}/${s.counts.medium}` +
        `  ${s.durationMs}ms`,
    );
    for (const f of s.findings) {
      if (f.severity === 'info') continue;
      const loc = f.file ?? f.url ?? '';
      console.log(`         · ${f.severity.toUpperCase().padEnd(8)} [${f.ruleId}] ${f.title}`);
      if (loc) console.log(`           at ${loc}${f.line ? `:${f.line}` : ''} (${f.source})`);
      const rc = f.rootCauses[0];
      if (rc) console.log(`           根因 → ${rc.kind} @ ${rc.file}${rc.line ? `:${rc.line}` : ''}`);
    }
    if (s.status === 'pass') {
      const clean = s.findings.some((f) => f.ruleId === 'COMPLIANT_CLEAN');
      console.log(`         ✓ 未发现中危及以上风险${clean ? '；合规基线检查通过' : ''}`);
    }
  }
  console.log(line);
  console.log(report.hasRisk ? ' 结论: 存在泄漏风险，巡检失败（exit 1）。请按各 finding 的根因与修复建议处理。' : ' 结论: 全部受审场景合规（exit 0）。');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  let report;
  if (args.json) {
    const originalLog = console.log;
    console.log = () => undefined;
    try {
      report = await runAudit(args.mode, args.scenarios.length ? args.scenarios : undefined);
    } finally {
      console.log = originalLog;
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    report = await runAudit(args.mode, args.scenarios.length ? args.scenarios : undefined);
    printHumanReport(report);
  }

  if (!args.noReport) {
    const reportsDir = path.join(repoRoot, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const jsonPath = path.isAbsolute(args.out) ? args.out : path.join(repoRoot, args.out);
    const htmlPath = path.isAbsolute(args.htmlOut) ? args.htmlOut : path.join(repoRoot, args.htmlOut);
    fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
    fs.writeFileSync(htmlPath, renderStaticReport(report));
    if (!args.json) {
      console.log(`\n 报告已写入:`);
      console.log(`   JSON  ${path.relative(repoRoot, jsonPath)}`);
      console.log(`   HTML  ${path.relative(repoRoot, htmlPath)} （浏览器打开即可查看）`);
    }
  }

  process.exitCode = report.hasRisk ? 1 : 0;
}

main().catch((err) => {
  console.error('[audit-cli] 运行失败:', err);
  process.exit(2);
});
