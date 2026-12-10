/** 审计器核心数据模型 */

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type AuditSource = 'static' | 'network';
export type AuditMode = 'static' | 'live' | 'all';
export type ScenarioStatus = 'pass' | 'fail' | 'error';

export type RuleId =
  | 'SM_MAP_FILE_PUBLIC'
  | 'SM_REFERENCE_COMMENT'
  | 'SM_INLINE_DATA_URI'
  | 'SM_SOURCES_CONTENT'
  | 'SM_SOURCE_TREE_EXPOSED'
  | 'SM_ABSOLUTE_PATH'
  | 'SM_DEPENDENCY_MAP_RESIDUAL'
  | 'NET_SOURCE_MAP_HEADER'
  | 'NET_MAP_FETCHED'
  | 'NET_BODY_LEAK'
  | 'SECRET_BUNDLED'
  | 'PATH_ABSOLUTE_BUNDLE'
  | 'COMPLIANT_CLEAN'
  | 'BUILD_MISSING';

export type FindingCategory = 'sourcemap' | 'path-disclosure' | 'secret' | 'network' | 'build';

export interface RootCause {
  id: string;
  /** 配置根因类型，如 vite.sourcemap / env.vite-secret / server.sourcemap-header / plugin.residual-copy */
  kind: string;
  /** 仓库相对路径 */
  file: string;
  line?: number;
  snippet?: string;
  description: string;
  recommendation: string;
  /** risk=导致泄漏的配置；control=合规措施 */
  level: 'risk' | 'control';
}

export interface Finding {
  /** 稳定唯一 id（规则 id + 位置哈希） */
  id: string;
  ruleId: RuleId | string;
  category: FindingCategory;
  severity: Severity;
  title: string;
  detail: string;
  /** 证据片段（密钥必须脱敏） */
  evidence?: string;
  /** 仓库相对文件路径（静态）或 URL（网络） */
  file?: string;
  line?: number;
  column?: number;
  url?: string;
  source: AuditSource;
  remediation: string;
  rootCauses: RootCause[];
  /** 仅用于根因精确关联的命中密钥明文（本地报告产物；展示与看板只使用脱敏 evidence） */
  secretValue?: string;
}

export interface CheckResult {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface NetworkRequestRecord {
  requestId: string;
  url: string;
  method: string;
  requestHeaders: Record<string, string>;
  status?: number;
  responseHeaders: Record<string, string>;
  mimeType?: string;
  body?: string;
  bodyTruncated?: boolean;
}

export interface NetworkCapture {
  url: string;
  requests: NetworkRequestRecord[];
  /** 浏览器内执行可控触发后捕获到的压缩堆栈 */
  capturedStacks: Array<{ kind: string; message: string; stack: string }>;
  scenarioBadge?: string;
  browser?: string;
  durationMs: number;
}

export interface ScenarioAuditResult {
  scenarioId: string;
  scenarioTitle: string;
  distDir: string;
  mode: AuditMode;
  built: boolean;
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  status: ScenarioStatus;
  findings: Finding[];
  rootCauses: RootCause[];
  controls: RootCause[];
  checks: CheckResult[];
  network?: NetworkCapture;
  counts: Record<Severity, number>;
  /** 命中的规则 id 去重列表（覆盖矩阵用） */
  hitRuleIds: string[];
  error?: string;
}

export interface AuditReport {
  generatedAt: string;
  tool: string;
  mode: AuditMode;
  repoRoot: string;
  results: ScenarioAuditResult[];
  totals: {
    scenarios: number;
    pass: number;
    fail: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
  };
  /** 所有风险项存在时 CLI/看板使用的失败标志 */
  hasRisk: boolean;
}

export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/** 任意 medium 及以上发现即判定巡检失败（“存在任意风险时返回失败状态”） */
export function resultHasRisk(result: ScenarioAuditResult): boolean {
  return result.findings.some((f) => f.severity === 'critical' || f.severity === 'high' || f.severity === 'medium');
}
