/**
 * 交付验收自检：把六场景的「预期泄漏类型 → 实际命中规则/根因」矩阵逐项核对，
 * 并复核合规版堆栈还原报告。全部满足则退出 0，否则退出 1。
 *
 * 用法：
 *   npx tsx tools/check-coverage.ts              # 重新执行 all 审计 + 读取堆栈校验报告
 *   npx tsx tools/check-coverage.ts --from-report # 仅依据 reports/audit-results.json 与 stack-verification.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS } from '../scenarios/registry';
import { runAudit } from '../audit/engine/auditor';
import type { AuditReport } from '../audit/types';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface CoverageIssue {
  scenario: string;
  message: string;
}

function evaluate(report: AuditReport, stackReport: { pass?: boolean } | null): { issues: CoverageIssue[]; lines: string[] } {
  const issues: CoverageIssue[] = [];
  const lines: string[] = [];

  for (const meta of SCENARIOS) {
    const result = report.results.find((r) => r.scenarioId === meta.id);
    if (!result) {
      issues.push({ scenario: meta.id, message: '审计结果缺少该场景' });
      continue;
    }
    const hitRules = new Set(result.findings.map((f) => f.ruleId));
    const rcKinds = new Set(result.rootCauses.map((r) => r.kind));
    const networkRules = new Set(result.findings.filter((f) => f.source === 'network').map((f) => f.ruleId));

    lines.push(`\n■ ${meta.id} ${meta.title} → status=${result.status}，规则=${result.hitRuleIds.join(',') || '（无）'}`);

    for (const expected of meta.expectedRuleIds) {
      if (expected === 'COMPLIANT_CLEAN') {
        if (!hitRules.has('COMPLIANT_CLEAN') || result.status !== 'pass') {
          issues.push({ scenario: meta.id, message: `合规基线未通过（缺少 COMPLIANT_CLEAN 或 status≠pass）` });
        }
        continue;
      }
      if (expected === 'ROOTCAUSE_ENV_VITE_SECRET') {
        if (![...rcKinds].some((k) => k.startsWith('env.vite-exposed-secret'))) {
          issues.push({ scenario: meta.id, message: '未关联 env.vite-exposed-secret 配置根因' });
        }
        continue;
      }
      if (!hitRules.has(expected)) {
        issues.push({ scenario: meta.id, message: `预期规则 ${expected} 未命中` });
      }
      // 关键泄漏类型还必须在真实流量通道中有证据（纯静态残留类除外）
      const networkRequired: string[] = {
        '01-public-map': ['NET_MAP_FETCHED'],
        '02-inline-map': ['SM_INLINE_DATA_URI', 'NET_BODY_LEAK'],
        '03-header-map': ['NET_SOURCE_MAP_HEADER', 'NET_MAP_FETCHED'],
        '05-env-leak': ['SECRET_BUNDLED'],
        '04-dep-residual': ['SM_DEPENDENCY_MAP_RESIDUAL'],
        '06-compliant': [],
      }[meta.id] ?? [];
      for (const rule of networkRequired) {
        if (!networkRules.has(rule) && rule !== 'SM_DEPENDENCY_MAP_RESIDUAL') {
          issues.push({ scenario: meta.id, message: `真实流量通道缺少规则 ${rule}` });
        }
      }
    }

    const expectFail = meta.expectedStatus === 'fail';
    if (expectFail && result.status === 'pass') {
      issues.push({ scenario: meta.id, message: '事故场景被误判为通过（漏报）' });
    }
    if (!expectFail && result.status !== 'pass') {
      issues.push({ scenario: meta.id, message: `合规场景应通过，实际 ${result.status}（误报）` });
    }
  }

  if (stackReport) {
    lines.push(`\n■ 合规版堆栈还原报告 pass=${stackReport.pass}`);
    if (!stackReport.pass) issues.push({ scenario: '06-compliant', message: 'stack-verification.json 显示堆栈还原校验未通过' });
  } else {
    issues.push({ scenario: '06-compliant', message: '缺少 reports/stack-verification.json，请先运行 npm run verify:stack' });
  }

  return { issues, lines };
}

async function main(): Promise<void> {
  const fromReport = process.argv.includes('--from-report');
  let report: AuditReport;
  if (fromReport) {
    const reportPath = path.join(repoRoot, 'reports', 'audit-results.json');
    if (!fs.existsSync(reportPath)) throw new Error('缺少 reports/audit-results.json，请先运行 npm run audit');
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as AuditReport;
  } else {
    report = await runAudit('all');
    fs.mkdirSync(path.join(repoRoot, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, 'reports', 'audit-results.json'), `${JSON.stringify(report, null, 2)}\n`);
  }

  const stackPath = path.join(repoRoot, 'reports', 'stack-verification.json');
  const stackReport = fs.existsSync(stackPath) ? (JSON.parse(fs.readFileSync(stackPath, 'utf8')) as { pass?: boolean }) : null;

  const { issues, lines } = evaluate(report, stackReport);
  // eslint-disable-next-line no-console
  console.log(lines.join('\n'));
  // eslint-disable-next-line no-console
  console.log('\n' + '='.repeat(80));
  if (issues.length === 0) {
    // eslint-disable-next-line no-console
    console.log('✅ 覆盖矩阵自检通过：六类泄漏全部被精准检出、根因可追溯、合规版通过且堆栈 100% 还原。');
  } else {
    // eslint-disable-next-line no-console
    console.log(`❌ 覆盖矩阵自检发现 ${issues.length} 个问题：`);
    for (const issue of issues) console.log(`  - [${issue.scenario}] ${issue.message}`);
  }
  fs.writeFileSync(
    path.join(repoRoot, 'reports', 'coverage-check.json'),
    `${JSON.stringify({ at: new Date().toISOString(), pass: issues.length === 0, issues }, null, 2)}\n`,
  );
  process.exitCode = issues.length === 0 ? 0 : 1;
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[check-coverage] 失败:', err);
  process.exit(2);
});
