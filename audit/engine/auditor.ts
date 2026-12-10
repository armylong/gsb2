/**
 * 审计编排：对一个或全部场景执行静态扫描 / 真实浏览器流量审计，
 * 关联配置根因，统计严重度与规则命中矩阵，产出 AuditReport。
 * 任何 medium 及以上风险都会使该场景 status=fail（CLI 据此返回退出码 1）。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, getScenario, type ScenarioMeta } from '../../scenarios/registry';
import type { AuditMode, AuditReport, Finding, ScenarioAuditResult, Severity } from '../types';
import { resultHasRisk } from '../types';
import { runStaticScan } from './static-scan';
import { analyzeRootCauses, type RootCauseAnalysis } from './root-cause';
import { captureNetwork } from './network-probe';
import { auditNetworkCapture } from './network-audit';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

function emptyCounts(): Record<Severity, number> {
  return { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
}

function attachRootCauses(finding: Finding, meta: ScenarioMeta, rc: RootCauseAnalysis): Finding {
  const risks = rc.risks;
  const byKind = (prefix: string): typeof risks => risks.filter((r) => r.kind.startsWith(prefix));
  let linked: typeof risks = [];

  switch (finding.ruleId) {
    case 'SECRET_BUNDLED': {
      // 按命中的密钥值精确关联到 .env 中对应的 VITE_ 变量行；无法匹配时回退到全部密钥根因
      if (finding.secretValue) {
        const envHit = rc.envSecrets.find((e) => e.value === finding.secretValue);
        if (envHit) {
          const exact = risks.find((r) => r.id === `rc-env-secret-${meta.id}-${envHit.key}`);
          if (exact) linked = [exact];
        }
      }
      if (linked.length === 0) linked = byKind('env.vite-exposed-secret');
      break;
    }
    case 'NET_SOURCE_MAP_HEADER':
      linked = [...byKind('server.sourcemap-response-header'), ...byKind('vite.build.sourcemap'), ...byKind('vite.plugin.strip-sourcemap-comment')];
      break;
    case 'SM_DEPENDENCY_MAP_RESIDUAL':
    case 'SM_ABSOLUTE_PATH':
      if (meta.id === '04-dep-residual' || /vendor|legacy-widget|node_modules/i.test(finding.file ?? finding.url ?? '')) {
        linked = [...byKind('vite.plugin.copy-dependency-residual'), ...byKind('dependency.map.absolute-sources')];
      } else {
        linked = byKind('vite.build.sourcemap');
      }
      break;
    case 'PATH_ABSOLUTE_BUNDLE':
      linked = meta.id === '04-dep-residual' ? [...byKind('vite.plugin.copy-dependency-residual'), ...byKind('dependency.map.absolute-sources')] : byKind('vite.build.sourcemap');
      break;
    case 'NET_MAP_FETCHED':
    case 'NET_BODY_LEAK':
      linked = [...byKind('vite.build.sourcemap'), ...byKind('server.sourcemap-response-header'), ...byKind('vite.plugin.strip-sourcemap-comment'), ...byKind('vite.plugin.copy-dependency-residual'), ...byKind('env.vite-exposed-secret')];
      break;
    default:
      // SM_MAP_FILE_PUBLIC / SM_REFERENCE_COMMENT / SM_INLINE_DATA_URI /
      // SM_SOURCES_CONTENT / SM_SOURCE_TREE_EXPOSED 等
      linked = [...byKind('vite.build.sourcemap'), ...byKind('vite.plugin.strip-sourcemap-comment'), ...byKind('vite.plugin.copy-dependency-residual'), ...byKind('dependency.map.absolute-sources')];
  }

  // 去重并保留顺序
  const seen = new Set<string>();
  finding.rootCauses = linked.filter((r) => {
    if (seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
  return finding;
}

export async function auditScenario(meta: ScenarioMeta, mode: AuditMode): Promise<ScenarioAuditResult> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const rc = analyzeRootCauses(meta);

  const result: ScenarioAuditResult = {
    scenarioId: meta.id,
    scenarioTitle: meta.title,
    distDir: meta.distDir,
    mode,
    built: true,
    startedAt,
    durationMs: 0,
    status: 'pass',
    findings: [],
    rootCauses: rc.risks,
    controls: rc.controls,
    checks: [],
    counts: emptyCounts(),
    hitRuleIds: [],
  };

  try {
    if (mode === 'static' || mode === 'all') {
      const scan = runStaticScan(meta);
      result.built = scan.built;
      result.checks.push(...scan.checks);
      for (const f of scan.findings) result.findings.push(attachRootCauses(f, meta, rc));
    }

    if (mode === 'live' || mode === 'all') {
      if (!result.built && mode === 'live') {
        // live 模式没有先跑静态扫描，这里仍需确认产物存在
        const fs = await import('node:fs');
        result.built = fs.existsSync(path.join(repoRoot, meta.distDir));
      }
      if (result.built) {
        const capture = await captureNetwork(meta);
        result.network = capture;
        const netFindings = auditNetworkCapture(capture);
        for (const f of netFindings) result.findings.push(attachRootCauses(f, meta, rc));
      } else {
        result.findings.push({
          id: `BUILD_MISSING-${meta.id}`,
          ruleId: 'BUILD_MISSING',
          category: 'build',
          severity: 'high',
          title: '场景产物缺失，无法进行浏览器流量审计',
          detail: `未找到 ${meta.distDir}，请先运行 npm run build:all。`,
          source: 'static',
          remediation: '运行 npm run build:all 后重新巡检。',
          rootCauses: [],
        });
      }
    }
  } catch (err) {
    result.status = 'error';
    result.error = (err as Error).stack ?? String(err);
    result.findings.push({
      id: `AUDIT_LIVE_ERROR-${meta.id}`,
      ruleId: 'AUDIT_LIVE_ERROR',
      category: 'network',
      severity: 'high',
      title: '浏览器流量审计执行失败',
      detail: (err as Error).message,
      source: 'network',
      remediation: '确认本机已安装 Chrome/Chromium（或设置 CHROME_BIN），且场景服务器端口未被占用。',
      rootCauses: [],
    });
  }

  for (const f of result.findings) result.counts[f.severity] += 1;
  result.hitRuleIds = [...new Set(result.findings.map((f) => f.ruleId))].sort();
  result.status = result.status === 'error' ? 'error' : resultHasRisk(result) ? 'fail' : 'pass';
  result.finishedAt = new Date().toISOString();
  result.durationMs = Date.now() - t0;
  return result;
}

export async function runAudit(mode: AuditMode = 'all', scenarioIds?: string[]): Promise<AuditReport> {
  const metas = scenarioIds && scenarioIds.length > 0 ? scenarioIds.map(getScenario) : SCENARIOS;
  const results: ScenarioAuditResult[] = [];
  for (const meta of metas) {
    // eslint-disable-next-line no-console
    console.log(`[audit] ${meta.id} · ${meta.title}（mode=${mode}）…`);
    const r = await auditScenario(meta, mode);
    results.push(r);
    const risk = r.status === 'pass' ? 'PASS' : r.status.toUpperCase();
    // eslint-disable-next-line no-console
    console.log(`[audit]   → ${risk}；发现 ${r.findings.length} 项（critical=${r.counts.critical} high=${r.counts.high} medium=${r.counts.medium}）；耗时 ${r.durationMs}ms`);
  }

  const totals = {
    scenarios: results.length,
    pass: results.filter((r) => r.status === 'pass').length,
    fail: results.filter((r) => r.status === 'fail' || r.status === 'error').length,
    critical: results.reduce((s, r) => s + r.counts.critical, 0),
    high: results.reduce((s, r) => s + r.counts.high, 0),
    medium: results.reduce((s, r) => s + r.counts.medium, 0),
    low: results.reduce((s, r) => s + r.counts.low, 0),
    info: results.reduce((s, r) => s + r.counts.info, 0),
  };

  return {
    generatedAt: new Date().toISOString(),
    tool: 'med-aftersales-leak-lab audit',
    mode,
    repoRoot,
    results,
    totals,
    hasRisk: results.some((r) => r.status !== 'pass'),
  };
}

export { SEVERITIES };
