/**
 * 共享核心：严格内容安全策略（CSP）定义与违规记录分类。
 *
 * 设计原则：
 *  - 策略中不出现任何放宽项：无 'unsafe-inline'、无 'unsafe-eval'、无通配源、无 data: 脚本；
 *  - 脚本 / 样式 / 图片 / 字体 / 连接全部仅允许 'self'（同源）；
 *  - default-src 'none' 兜底，base-uri / object-src / frame-ancestors 全部锁死；
 *  - report-uri 指向本工程本地服务的收集端点。
 *
 * 该模块同时被 Node 服务端、合规检查器、CLI 与 Playwright 验证脚本使用，
 * 保证「下发的头」「审计分类」「E2E 断言」三者口径一致。
 */

export const CSP_REPORT_PATH = '/csp/report';

/** 严格策略指令（不含 report-uri，report-uri 由 buildStrictCspHeader 追加）。 */
export const STRICT_CSP_DIRECTIVES: readonly string[] = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];

/** 下发给浏览器的完整 CSP 响应头值（带 report-uri，无任何放宽项）。 */
export function buildStrictCspHeader(reportPath: string = CSP_REPORT_PATH): string {
  return [...STRICT_CSP_DIRECTIVES, `report-uri ${reportPath}`].join('; ');
}

/** 断言策略字符串不含放宽项；供测试与检查器复用。 */
export function assertNoCspRelaxations(header: string): void {
  const forbidden = ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", 'unsafe-inline', 'unsafe-eval'];
  const lower = header.toLowerCase();
  for (const token of forbidden) {
    if (lower.includes(token.toLowerCase())) {
      throw new Error(`CSP 策略包含不允许的放宽项: ${token}`);
    }
  }
  // 不允许 http/https 通配或 * 源（'self' 除外）
  if (/\s\*(\s|;|$)/.test(header) || /https?:\/\/\*/.test(lower)) {
    throw new Error('CSP 策略包含通配源');
  }
}

/** 浏览器上报的原始 csp-report 对象（字段名按 CSP 报告规范）。 */
export interface RawCspReport {
  'document-uri'?: string;
  referrer?: string;
  'violated-directive'?: string;
  'effective-directive'?: string;
  'original-policy'?: string;
  disposition?: string;
  'blocked-uri'?: string;
  'line-number'?: number;
  'column-number'?: number;
  'source-file'?: string;
  'status-code'?: number;
  'script-sample'?: string;
  [key: string]: unknown;
}

/** 违规冲突族（与任务要求的六类冲突一一对应，外加资源类兜底）。 */
export type ViolationCategory =
  | 'inline-script' // 内联 <script> 执行点
  | 'inline-event-handler' // 内联事件属性（onclick=... 等）
  | 'unsafe-eval' // eval / new Function / 字符串定时器等动态求值
  | 'inline-style' // <style> 块 / style 属性等内联样式
  | 'unauthorized-script' // 未纳入授权的脚本加载（静态标签或动态注入）
  | 'unauthorized-connection' // 违规外联（fetch / XHR / sendBeacon / 图片信标等）
  | 'unauthorized-resource' // 其他未授权资源引用（样式 / 字体 / 框架 / base 等）
  | 'unknown';

export const CATEGORY_LABELS: Record<ViolationCategory, string> = {
  'inline-script': '内联脚本',
  'inline-event-handler': '内联事件处理器',
  'unsafe-eval': '动态求值 (eval/Function)',
  'inline-style': '内联样式',
  'unauthorized-script': '未授权脚本加载',
  'unauthorized-connection': '违规外联',
  'unauthorized-resource': '未授权资源引用',
  unknown: '未分类 CSP 违规',
};

/** 演练探针场景名（页面侧在发起受控攻击前上报，用于与 CSP 报告做场景关联）。 */
export type LabScenario =
  | 'inline-script'
  | 'inline-handler'
  | 'eval'
  | 'function-ctor'
  | 'inline-style'
  | 'bad-script'
  | 'exfil-fetch'
  | 'exfil-img';

export const SCENARIO_CATEGORY: Record<LabScenario, ViolationCategory> = {
  'inline-script': 'inline-script',
  'inline-handler': 'inline-event-handler',
  eval: 'unsafe-eval',
  'function-ctor': 'unsafe-eval',
  'inline-style': 'inline-style',
  'bad-script': 'unauthorized-script',
  'exfil-fetch': 'unauthorized-connection',
  'exfil-img': 'unauthorized-connection',
};

export function pathnameOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).pathname;
  } catch {
    return url.split('?')[0] ?? '';
  }
}

function directiveName(report: RawCspReport): string {
  return (report['effective-directive'] || report['violated-directive'] || '').toLowerCase();
}

function blockedUri(report: RawCspReport): string {
  return (report['blocked-uri'] || '').toLowerCase();
}

/**
 * 去掉 CSP3 粒度后缀：script-src-elem -> script-src；style-src-attr -> style-src。
 * 现代 Chrome 对不同执行点上报不同的 effective-directive，这是区分
 * 「内联 <script> 元素」与「内联事件处理器」、「<style> 块」与「style 属性」的权威信号。
 */
function baseDirective(dir: string): string {
  const granular = /^([a-z-]+?)-(?:elem|attr)$/.exec(dir);
  return granular?.[1] ?? dir;
}

function isExternalBlockedUri(blocked: string): boolean {
  return (
    blocked.startsWith('http://') ||
    blocked.startsWith('https://') ||
    blocked.startsWith('//') ||
    blocked.startsWith('data:') ||
    blocked.startsWith('blob:')
  );
}

/**
 * 仅依据 CSP 报告原始字段分类（不使用探针关联）。
 *
 * 关键经验（Chrome 实际上报，2026-12 实测）：
 *  - eval / Function 被拦时 effective-directive=script-src、blocked-uri="eval"；
 *  - 内联 <script> 块被拦：effective-directive=script-src-elem、blocked-uri="inline"；
 *  - 内联事件属性被拦：effective-directive=script-src-attr、blocked-uri="inline"；
 *  - <style> 块被拦：style-src-elem；style="" 属性被拦：style-src-attr；
 *  - 外部资源被拦时 blocked-uri 为完整 URL。
 */
export function classifyRawCspReport(report: RawCspReport): ViolationCategory {
  const dir = directiveName(report);
  const base = baseDirective(dir);
  const blocked = blockedUri(report);
  const sample = (report['script-sample'] || '').toLowerCase();

  if (base.startsWith('style-src')) {
    if (blocked === 'inline' || blocked === '') return 'inline-style';
    return 'unauthorized-resource'; // 跨源样式表 / 字体样式等
  }

  if (base.startsWith('script-src')) {
    if (blocked === 'eval' || blocked === 'wasm-eval') return 'unsafe-eval';
    if (isExternalBlockedUri(blocked)) return 'unauthorized-script';
    if (blocked.startsWith('javascript:')) return 'inline-event-handler';
    if (blocked === 'inline' || blocked === '') {
      // *-attr 粒度指令专管内联事件属性（onclick= 等）；*-elem 管 <script> 元素。
      if (dir.endsWith('-attr')) return 'inline-event-handler';
      return 'inline-script';
    }
    if (dir.endsWith('-attr')) return 'inline-event-handler';
    // 启发式兜底：事件处理器样本常携带处理器体标记。
    if (/on[a-z]{2,20}\s*=|__lab_handler|legacy_.*handler/.test(sample)) {
      return 'inline-event-handler';
    }
    return 'inline-script';
  }

  if (
    base.startsWith('connect-src') ||
    base.startsWith('img-src') ||
    base.startsWith('font-src') ||
    base.startsWith('media-src') ||
    base.startsWith('manifest-src') ||
    base.startsWith('worker-src') ||
    base.startsWith('child-src') ||
    base.startsWith('prefetch-src')
  ) {
    return 'unauthorized-connection';
  }

  if (base.startsWith('frame-src')) return 'unauthorized-resource';
  if (base.startsWith('base-uri') || base.startsWith('object-src') || base.startsWith('form-action')) {
    return 'unauthorized-resource';
  }

  return 'unknown';
}

/**
 * 分类入口：先按原始字段分类；仅当演练探针场景与原始分类兼容时才采用探针场景
 * （用于补充 scenarioLabel 与在旧浏览器缺少粒度指令时细化内联事件）。
 * 不兼容的探针绝不覆盖浏览器原始证据。
 */
export function classifyCspReport(
  report: RawCspReport,
  correlation?: { scenario?: LabScenario } | null,
): ViolationCategory {
  const raw = classifyRawCspReport(report);
  if (correlation?.scenario) {
    const probeCategory = SCENARIO_CATEGORY[correlation.scenario];
    if (probeCategory === raw) return probeCategory;
    if (raw === 'inline-script' && probeCategory === 'inline-event-handler') {
      return 'inline-event-handler';
    }
  }
  return raw;
}

/** 把任意请求体规整为 RawCspReport（兼容 { "csp-report": {...} } 包裹与裸报告）。 */
export function unwrapCspReport(body: unknown): RawCspReport | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  if (obj['csp-report'] && typeof obj['csp-report'] === 'object') {
    return obj['csp-report'] as RawCspReport;
  }
  if (
    'violated-directive' in obj ||
    'effective-directive' in obj ||
    'blocked-uri' in obj ||
    'document-uri' in obj
  ) {
    return obj as RawCspReport;
  }
  return null;
}

/** 冲突族的展示顺序（审计台 / 验证断言使用）。 */
export const CATEGORY_ORDER: ViolationCategory[] = [
  'inline-script',
  'inline-event-handler',
  'unsafe-eval',
  'inline-style',
  'unauthorized-script',
  'unauthorized-connection',
  'unauthorized-resource',
  'unknown',
];
