/**
 * 规则目录与内容级特征分析：
 *  - Source Map JSON 结构分析（sources / sourcesContent / 绝对路径 / 目录结构 / 依赖残留）
 *  - JS/CSS/HTML 文本中的映射指令与内联 data URI 分析
 *  - 敏感配置/密钥特征扫描（全部为本地正则，离线运行）
 */
import type { RuleId, Severity } from '../types';

export interface RuleMeta {
  ruleId: RuleId;
  title: string;
  severity: Severity;
  category: 'sourcemap' | 'path-disclosure' | 'secret' | 'network' | 'build';
  description: string;
  remediation: string;
}

export const RULE_CATALOG: Record<string, RuleMeta> = {
  SM_MAP_FILE_PUBLIC: {
    ruleId: 'SM_MAP_FILE_PUBLIC',
    title: '公开目录存在可下载的 Source Map 文件',
    severity: 'high',
    category: 'sourcemap',
    description: '构建产物中包含 .map 文件且位于 Web 发布目录，攻击者可直接下载并还原源码。',
    remediation: '生产构建使用 sourcemap: "hidden"，构建后将 .map 移出 dist 到内部制品库离线保管；或关闭 sourcemap。',
  },
  SM_REFERENCE_COMMENT: {
    ruleId: 'SM_REFERENCE_COMMENT',
    title: '脚本通过 sourceMappingURL 公开引用映射',
    severity: 'high',
    category: 'sourcemap',
    description: 'JS 末尾存在 //# sourceMappingURL=... 指令，浏览器 DevTools 与任何人都可据此拉取映射。',
    remediation: '不要在生产产物中写入映射引用；如确需排障，使用 hidden 映射 + 离线还原流程。',
  },
  SM_INLINE_DATA_URI: {
    ruleId: 'SM_INLINE_DATA_URI',
    title: 'Source Map 以 base64 内联在脚本中',
    severity: 'critical',
    category: 'sourcemap',
    description: '脚本末尾携带 data:application/json;base64,... 内联映射，解码后包含完整源码。',
    remediation: '禁止 sourcemap: "inline"；改为 hidden 外部映射并隔离保管。',
  },
  SM_SOURCES_CONTENT: {
    ruleId: 'SM_SOURCES_CONTENT',
    title: '映射内嵌 sourcesContent（完整原始源码）',
    severity: 'critical',
    category: 'sourcemap',
    description: 'source map 的 sourcesContent 字段包含原始 TS/JS 全文，拿到 map 即拿到源码。',
    remediation: '对外产物不得携带含 sourcesContent 的映射；内部映射也应限制访问。',
  },
  SM_SOURCE_TREE_EXPOSED: {
    ruleId: 'SM_SOURCE_TREE_EXPOSED',
    title: '映射 sources 暴露原始目录结构',
    severity: 'medium',
    category: 'sourcemap',
    description: 'sources 中出现 src/features/... 等原始工程路径，泄露模块划分与业务结构。',
    remediation: '生产映射仅内部保存；如需对外错误监控，使用不含源码路径的上传/裁剪方案。',
  },
  SM_ABSOLUTE_PATH: {
    ruleId: 'SM_ABSOLUTE_PATH',
    title: '映射暴露构建机本机绝对路径',
    severity: 'critical',
    category: 'path-disclosure',
    description: 'sources 中出现 /Users/<name>/...、/home/... 或 C:\\Users\\... 等构建机绝对路径，泄露用户名、工程布局与内部环境。',
    remediation: '在 CI 中使用可复现的容器路径构建；对依赖映射做 sources 重写/剥离；禁止残留第三方 map。',
  },
  SM_DEPENDENCY_MAP_RESIDUAL: {
    ruleId: 'SM_DEPENDENCY_MAP_RESIDUAL',
    title: '第三方依赖 Source Map 残留在静态包',
    severity: 'high',
    category: 'sourcemap',
    description: 'assets/vendor、node_modules 或依赖包 dist 中的 .map 被一并发布，常附带绝对路径与依赖源码。',
    remediation: '发布前清理 vendor/node_modules 中的 *.map；依赖产物只打包运行时文件，映射统一由内部流程收集。',
  },
  NET_SOURCE_MAP_HEADER: {
    ruleId: 'NET_SOURCE_MAP_HEADER',
    title: 'HTTP 响应头隐式指向 Source Map',
    severity: 'high',
    category: 'network',
    description: '真实浏览器流量中 JS 响应携带 SourceMap / X-SourceMap 头，即使脚本内无引用也会暴露映射地址。',
    remediation: '静态服务器/CDN 不得为生产 JS 下发 SourceMap 响应头；映射只走内部受控通道。',
  },
  NET_MAP_FETCHED: {
    ruleId: 'NET_MAP_FETCHED',
    title: '浏览器实际请求了 Source Map（可达性证实）',
    severity: 'high',
    category: 'network',
    description: '真实浏览器网络记录中出现 .map 请求且响应成功，证明映射对终端用户可达。',
    remediation: '从发布目录移除映射并在服务器/CDN 层拒绝 .map 请求（404/403）。',
  },
  NET_BODY_LEAK: {
    ruleId: 'NET_BODY_LEAK',
    title: '网络响应体中检出源码映射/密钥泄漏',
    severity: 'critical',
    category: 'network',
    description: '通过真实浏览器流量获取的 JS/Map 响应体中检出内联映射、映射指令或敏感密钥。',
    remediation: '按对应静态规则修复构建与发布配置后重新发版。',
  },
  SECRET_BUNDLED: {
    ruleId: 'SECRET_BUNDLED',
    title: '敏感密钥/配置被打包进前端静态产物',
    severity: 'critical',
    category: 'secret',
    description: '产物中检出 API Key、签名密钥、令牌或云 AccessKey 等明文敏感配置。',
    remediation: '密钥严禁加 VITE_ 前缀进入客户端；改为后端代理/短时令牌；轮换已泄漏密钥；清理 .env 与构建缓存。',
  },
  PATH_ABSOLUTE_BUNDLE: {
    ruleId: 'PATH_ABSOLUTE_BUNDLE',
    title: 'JS/CSS 产物中包含本机绝对路径字符串',
    severity: 'high',
    category: 'path-disclosure',
    description: '压缩后的脚本/样式中直接出现构建机绝对路径。',
    remediation: '检查 define/常量与依赖代码中的路径注入，使用相对路径或运行时配置。',
  },
  COMPLIANT_CLEAN: {
    ruleId: 'COMPLIANT_CLEAN',
    title: '合规基线检查通过',
    severity: 'info',
    category: 'sourcemap',
    description: '发布产物无映射文件、无映射引用、无源码片段、无敏感密钥；内部映射已离线隔离。',
    remediation: '保持该基线，并将堆栈还原纳入售后排障流程。',
  },
  BUILD_MISSING: {
    ruleId: 'BUILD_MISSING',
    title: '场景产物缺失，无法审计',
    severity: 'high',
    category: 'build',
    description: '未找到该场景的 dist 目录，请先执行 npm run build:all。',
    remediation: '运行 npm run build:all 后重新巡检。',
  },
};

/* ------------------------------ Source Map 分析 ------------------------------ */

export interface MapSignals {
  sources: string[];
  hasSourcesContent: boolean;
  sourcesContentCount: number;
  embeddedSourceChars: number;
  absolutePaths: string[];
  treePaths: string[];
  dependencyPaths: string[];
}

/**
 * 高置信度的构建机绝对路径签名：
 * 必须包含 Users/home/root 下的具体用户目录（或 Windows 盘符路径），
 * 避免把相对源码树中的 /src/data/xxx.ts 这类片段误判为绝对路径。
 */
const ABS_PATH_RE = /(?:file:\/\/)?\/(?:Users|home|root)\/[A-Za-z0-9._-]+\/[^\s"'<>)]*|[A-Za-z]:\\(?:Users|home|root)\\[^\s"'<>)]+/g;
const TREE_PATH_RE = /(?:^|\/)(src|packages)\/[^\s"'<>)]+\.(ts|tsx|js|mjs|vue)$/;
const DEP_PATH_RE = /(node_modules|assets\/vendor|vendor\/|legacy-widget|@med\/|\/dist\/)/;

export function inspectMapObject(map: unknown): MapSignals {
  const m = (map ?? {}) as { sources?: unknown; sourcesContent?: unknown };
  const sources = Array.isArray(m.sources) ? (m.sources as unknown[]).map((s) => String(s)) : [];
  const contents = Array.isArray(m.sourcesContent) ? (m.sourcesContent as unknown[]) : [];
  const stringContents = contents.filter((c): c is string => typeof c === 'string');

  const absolutePaths = new Set<string>();
  const treePaths = new Set<string>();
  const dependencyPaths = new Set<string>();
  // 过滤教学文案中的示意路径（如 /Users/...），只认真实存在的多级绝对路径
  const isRealAbsolutePath = (p: string): boolean => !p.includes('...') && !p.includes('•') && p.split('/').filter(Boolean).length >= 2;

  for (const source of sources) {
    const abs = source.match(ABS_PATH_RE);
    if (abs) abs.forEach((p) => {
      const normalized = p.replace(/^file:\/\//, '');
      if (isRealAbsolutePath(normalized)) absolutePaths.add(normalized);
    });
    if (TREE_PATH_RE.test(source) || source.includes('/src/') || /(^|\/)\.\.\/.*\/src\//.test(source)) {
      treePaths.add(source);
    }
    if (DEP_PATH_RE.test(source)) dependencyPaths.add(source);
  }
  // sourcesContent 里也可能内嵌绝对路径（例如依赖源码中的常量）
  for (const content of stringContents) {
    const abs = content.match(ABS_PATH_RE);
    if (abs) {
      abs.slice(0, 5).forEach((p) => {
        const normalized = p.replace(/^file:\/\//, '');
        if (isRealAbsolutePath(normalized)) absolutePaths.add(normalized);
      });
    }
  }

  return {
    sources,
    hasSourcesContent: stringContents.length > 0,
    sourcesContentCount: stringContents.length,
    embeddedSourceChars: stringContents.reduce((sum, c) => sum + c.length, 0),
    absolutePaths: [...absolutePaths].slice(0, 10),
    treePaths: [...treePaths].slice(0, 20),
    dependencyPaths: [...dependencyPaths].slice(0, 20),
  };
}

/** 解析内联 data URI 中的 source map（兼容 data:application/json;charset=utf-8;base64,） */
export function decodeInlineSourceMap(dataUri: string): { map: unknown; base64Length: number } | null {
  const match = /^data:application\/json(?:;[^,]*)?;base64,([A-Za-z0-9+/=\r\n]+)$/.exec(dataUri.trim());
  if (!match) return null;
  try {
    const json = Buffer.from(match[1].replace(/\s/g, ''), 'base64').toString('utf8');
    return { map: JSON.parse(json), base64Length: match[1].length };
  } catch {
    return null;
  }
}

/* ------------------------------ 密钥特征扫描 ------------------------------ */

export interface SecretRule {
  ruleId: string;
  label: string;
  regex: RegExp;
  severity: Severity;
  /** 用于把命中值关联回 .env 变量名 */
  envKeyHint?: RegExp;
}

export const SECRET_RULES: SecretRule[] = [
  {
    ruleId: 'SECRET_BUNDLED',
    label: 'OpenAI/通用 sk- 风格 API Key',
    regex: /sk-[A-Za-z0-9][A-Za-z0-9_-]{11,}/g,
    severity: 'critical',
  },
  {
    ruleId: 'SECRET_BUNDLED',
    label: 'medsec_/业务签名密钥',
    regex: /[a-z][a-z0-9]*_(?:live|prod|production|test|dev)_[A-Za-z0-9]{16,}/g,
    severity: 'critical',
  },
  {
    ruleId: 'SECRET_BUNDLED',
    label: '内部 tok_ 令牌',
    regex: /tok(?:en)?_[A-Za-z0-9_-]{12,}/g,
    severity: 'critical',
  },
  {
    ruleId: 'SECRET_BUNDLED',
    label: 'AWS Access Key ID（AKIA…）',
    regex: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA)[0-9A-Z]{16}\b/g,
    severity: 'critical',
  },
  {
    ruleId: 'SECRET_BUNDLED',
    label: 'GitHub Token（ghp_…）',
    regex: /\bghp_[A-Za-z0-9]{36}\b/g,
    severity: 'critical',
  },
  {
    ruleId: 'SECRET_BUNDLED',
    label: 'Slack Token（xox…）',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    severity: 'critical',
  },
  {
    ruleId: 'SECRET_BUNDLED',
    label: '私钥 PEM 块',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----/g,
    severity: 'critical',
  },
  {
    ruleId: 'SECRET_BUNDLED',
    label: '赋值形式的敏感配置（apiKey/secret/token = 长字符串）',
    regex: /["']?(?:api[_-]?key|api[_-]?secret|signing[_-]?secret|secret[_-]?key|access[_-]?token|internal[_-]?token)["']?\s*[:=]\s*["']([A-Za-z0-9][A-Za-z0-9_./-]{15,})["']/gi,
    severity: 'critical',
  },
];

export interface SecretMatch {
  value: string;
  label: string;
  index: number;
  masked: string;
}

export function maskValue(value: string): string {
  if (value.length <= 10) return `${value.slice(0, 2)}••••`;
  return `${value.slice(0, 6)}${'•'.repeat(8)}${value.slice(-4)}`;
}

/** 扫描一段文本中的全部密钥命中（去重） */
export function scanSecrets(text: string): SecretMatch[] {
  const hits = new Map<string, SecretMatch>();
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    let guard = 0;
    while ((match = rule.regex.exec(text)) !== null && guard < 50) {
      guard += 1;
      // 赋值型规则的捕获组是密钥本身；其余取整段
      const value = match[1] && /^[A-Za-z0-9_./-]{15,}$/.test(match[1]) ? match[1] : match[0];
      if (!hits.has(value)) {
        hits.set(value, { value, label: rule.label, index: match.index, masked: maskValue(value) });
      }
      if (match.index === rule.regex.lastIndex) rule.regex.lastIndex += 1;
    }
  }
  return [...hits.values()];
}

/** 扫描 JS/CSS 文本中的构建机绝对路径字符串（排除 source map sources 已单独分析的场景与示意文案） */
export function scanAbsolutePathsInText(text: string): string[] {
  const found = new Set<string>();
  const re = new RegExp(ABS_PATH_RE.source, 'g');
  let match: RegExpExecArray | null;
  let guard = 0;
  while ((match = re.exec(text)) !== null && guard < 30) {
    guard += 1;
    const p = match[0].replace(/^file:\/\//, '');
    if (p.includes('...') || p.includes('•')) continue;
    if (p.split('/').filter(Boolean).length < 2) continue;
    found.add(p);
  }
  return [...found].slice(0, 10);
}

/** 提取文本中所有 sourceMappingURL 指令（含 data URI 与外部引用） */
export interface MappingDirective {
  raw: string;
  target: string;
  isInline: boolean;
  index: number;
}

export function extractMappingDirectives(text: string): MappingDirective[] {
  const out: MappingDirective[] = [];
  const re = /\/\/[#@]\s*sourceMappingURL=([^\r\n'"]+)/g;
  let match: RegExpExecArray | null;
  let guard = 0;
  while ((match = re.exec(text)) !== null && guard < 20) {
    guard += 1;
    const target = match[1].trim();
    out.push({
      raw: match[0],
      target,
      isInline: target.startsWith('data:'),
      index: match.index,
    });
  }
  return out;
}

/** 由规则 id 生成稳定 finding id */
export function findingId(ruleId: string, location: string): string {
  let hash = 0;
  const str = `${ruleId}:${location}`;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return `${ruleId}-${hash.toString(16)}`;
}
