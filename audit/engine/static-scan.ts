/**
 * 静态产物扫描器：递归审计某个场景的 dist 目录，
 * 覆盖外部 map、内联 data URI map、映射引用注释、sourcesContent、
 * 原始目录结构、本机绝对路径、第三方残留 map、密钥残留与绝对路径字符串。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CheckResult, Finding } from '../types';
import type { ScenarioMeta } from '../../scenarios/registry';
import {
  RULE_CATALOG,
  inspectMapObject,
  decodeInlineSourceMap,
  scanSecrets,
  scanAbsolutePathsInText,
  extractMappingDirectives,
  findingId,
  type MapSignals,
} from './rules';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export interface StaticScanResult {
  built: boolean;
  findings: Finding[];
  checks: CheckResult[];
  mapFiles: string[];
  secretValues: string[];
  directiveCount: number;
  inlineCount: number;
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function relRepo(abs: string): string {
  return path.relative(repoRoot, abs).split(path.sep).join('/');
}

function makeFinding(
  ruleId: string,
  location: string,
  overrides: Partial<Finding> & { title?: string; detail?: string } = {},
): Finding {
  const meta = RULE_CATALOG[ruleId];
  return {
    id: findingId(ruleId, location),
    ruleId,
    category: meta?.category ?? 'sourcemap',
    severity: meta?.severity ?? 'high',
    title: overrides.title ?? meta?.title ?? ruleId,
    detail: overrides.detail ?? meta?.description ?? '',
    remediation: meta?.remediation ?? '',
    source: 'static',
    rootCauses: [],
    ...overrides,
  };
}

/** 对一个 source map JSON 对象产出结构性发现（fileLabel 为展示用位置）；静态/网络审计共用 */
export function findingsFromMap(
  map: unknown,
  fileLabel: string,
  source: 'static' | 'network',
  locationPrefix: string,
): Finding[] {
  const signals: MapSignals = inspectMapObject(map);
  const out: Finding[] = [];

  const isResidualDependency =
    /(^|\/)(vendor|node_modules)(\/|$)/.test(fileLabel) || /legacy-widget/i.test(fileLabel);

  if (isResidualDependency) {
    out.push(
      makeFinding('SM_DEPENDENCY_MAP_RESIDUAL', `${locationPrefix}:dep`, {
        source,
        file: fileLabel,
        detail: `检测到第三方依赖自带的 source map 残留在发布目录：${fileLabel}。该映射通常包含依赖原始源码与构建路径。`,
        evidence: `sources: ${signals.sources.slice(0, 3).join(' | ')}`,
      }),
    );
  }

  if (signals.absolutePaths.length > 0) {
    out.push(
      makeFinding('SM_ABSOLUTE_PATH', `${locationPrefix}:abs`, {
        source,
        file: fileLabel,
        severity: 'critical',
        detail: `映射 sources/sourcesContent 中出现 ${signals.absolutePaths.length} 条构建机本机绝对路径，直接暴露工程师用户名、工程目录与内部环境。`,
        evidence: signals.absolutePaths.map((p) => `→ ${p}`).join('\n'),
      }),
    );
  }

  if (signals.hasSourcesContent) {
    out.push(
      makeFinding('SM_SOURCES_CONTENT', `${locationPrefix}:content`, {
        source,
        file: fileLabel,
        severity: 'critical',
        detail: `映射内嵌 ${signals.sourcesContentCount} 份 sourcesContent（合计约 ${signals.embeddedSourceChars} 字符），原始 TypeScript/JavaScript 全文可被直接还原。`,
        evidence: `sourcesContent 文件数=${signals.sourcesContentCount}；示例源：${signals.sources[0] ?? '(unknown)'}`,
      }),
    );
  }

  if (signals.treePaths.length > 0) {
    out.push(
      makeFinding('SM_SOURCE_TREE_EXPOSED', `${locationPrefix}:tree`, {
        source,
        file: fileLabel,
        severity: 'medium',
        detail: '映射 sources 暴露了原始工程目录结构（src/features、packages 等模块划分），帮助攻击者理解业务与定位薄弱点。',
        evidence: signals.treePaths.slice(0, 8).map((p) => p).join('\n'),
      }),
    );
  }

  return out;
}

const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.css', '.html', '.htm', '.json', '.txt', '.svg']);

export function runStaticScan(meta: ScenarioMeta): StaticScanResult {
  const distAbs = path.join(repoRoot, meta.distDir);
  const result: StaticScanResult = {
    built: fs.existsSync(distAbs),
    findings: [],
    checks: [],
    mapFiles: [],
    secretValues: [],
    directiveCount: 0,
    inlineCount: 0,
  };

  if (!result.built) {
    result.findings.push(
      makeFinding('BUILD_MISSING', meta.distDir, {
        detail: `未找到产物目录 ${meta.distDir}，请先运行 npm run build:all。`,
        file: meta.distDir,
      }),
    );
    result.checks.push({ id: 'artifact', label: '场景产物存在', ok: false, detail: meta.distDir });
    return result;
  }

  const files = walkFiles(distAbs);
  const seenFindingIds = new Set<string>();
  const pushFinding = (f: Finding): void => {
    if (seenFindingIds.has(f.id)) return;
    seenFindingIds.add(f.id);
    result.findings.push(f);
  };

  let hasAnyDirective = false;
  let hasInline = false;
  let secretCount = 0;

  for (const fileAbs of files) {
    const rel = relRepo(fileAbs);
    const ext = path.extname(fileAbs).toLowerCase();

    if (ext === '.map') {
      result.mapFiles.push(rel);
      // 任何位于发布目录的 .map 本身就是公开映射暴露
      pushFinding(
        makeFinding('SM_MAP_FILE_PUBLIC', rel, {
          file: rel,
          detail: `发布产物中存在 source map 文件 ${rel}（${fs.statSync(fileAbs).size}B），可通过 HTTP 直接下载。`,
          evidence: `HTTP 路径推测: /${path.relative(path.join(repoRoot, meta.distDir), fileAbs).split(path.sep).join('/')}`,
        }),
      );
      try {
        const mapJson = JSON.parse(fs.readFileSync(fileAbs, 'utf8')) as unknown;
        for (const f of findingsFromMap(mapJson, rel, 'static', `map:${rel}`)) pushFinding(f);
      } catch (err) {
        pushFinding(
          makeFinding('SM_MAP_FILE_PUBLIC', `${rel}:parse`, {
            file: rel,
            severity: 'medium',
            detail: `map 文件无法解析为 JSON：${(err as Error).message}`,
          }),
        );
      }
      continue;
    }

    if (!TEXT_EXT.has(ext)) continue;

    let text: string;
    try {
      text = fs.readFileSync(fileAbs, 'utf8');
    } catch {
      continue;
    }
    // 限制单文件扫描体量（本工程产物均很小）
    const scanText = text.length > 4_000_000 ? text.slice(0, 4_000_000) : text;

    // 1) sourceMappingURL 指令
    const directives = extractMappingDirectives(scanText);
    for (const directive of directives) {
      hasAnyDirective = true;
      result.directiveCount += 1;
      const location = `${rel}#${directive.index}`;
      if (directive.isInline) {
        hasInline = true;
        result.inlineCount += 1;
        const decoded = decodeInlineSourceMap(directive.target);
        pushFinding(
          makeFinding('SM_INLINE_DATA_URI', location, {
            file: rel,
            line: scanText.slice(0, directive.index).split('\n').length,
            detail: `脚本中内联了 base64 编码的 source map（data URI 长度 ${directive.target.length} 字符），这是“完整源码以编码形式内联”的典型事故签名。`,
            evidence: `${directive.target.slice(0, 90)}…`,
          }),
        );
        if (decoded) {
          for (const f of findingsFromMap(decoded.map, `${rel}#inline-map`, 'static', `inline:${rel}:${directive.index}`)) {
            pushFinding(f);
          }
        }
      } else {
        const target = directive.target.split('?')[0];
        const targetAbs = path.resolve(path.dirname(fileAbs), target);
        const targetRel = relRepo(targetAbs);
        const targetExists = fs.existsSync(targetAbs);
        pushFinding(
          makeFinding('SM_REFERENCE_COMMENT', location, {
            file: rel,
            line: scanText.slice(0, directive.index).split('\n').length,
            evidence: `${directive.raw.slice(0, 160)}${targetExists ? `；目标文件存在: ${targetRel}` : '；目标文件不存在（可能仅为残留引用）'}`,
            detail: `脚本通过 sourceMappingURL 引用外部映射 ${target}${targetExists ? '，且映射文件就在发布目录中、可公开访问' : ''}。`,
          }),
        );
      }
    }

    // 2) 密钥/敏感配置
    const secrets = scanSecrets(scanText);
    for (const hit of secrets) {
      secretCount += 1;
      if (!result.secretValues.includes(hit.value)) result.secretValues.push(hit.value);
      const line = scanText.slice(0, hit.index).split('\n').length;
      pushFinding(
        makeFinding('SECRET_BUNDLED', `${rel}:secret:${hit.value.slice(0, 12)}`, {
          file: rel,
          line,
          severity: 'critical',
          secretValue: hit.value,
          detail: `在产物 ${rel} 中检出敏感配置特征（${hit.label}）。该值由构建期环境变量静态替换而来，任何用户均可在浏览器拿到。`,
          evidence: `命中位置≈第 ${line} 行；脱敏值 ${hit.masked}；规则 ${hit.label}`,
        }),
      );
    }

    // 3) 绝对路径字符串
    const absPaths = scanAbsolutePathsInText(scanText);
    for (const p of absPaths) {
      // map 类内容已在 map 分析中报告；这里只报告脚本/样式文本中的路径
      if (ext === '.json' && p.endsWith('.map')) continue;
      pushFinding(
        makeFinding('PATH_ABSOLUTE_BUNDLE', `${rel}:abspath:${p}`, {
          file: rel,
          severity: 'high',
          evidence: p,
          detail: `产物文本中包含构建机绝对路径 ${p}，泄漏本机用户名与工程位置。`,
        }),
      );
    }
  }

  // 合规基线检查
  const noMapFiles = result.mapFiles.length === 0;
  const noDirectives = !hasAnyDirective;
  const noSecrets = secretCount === 0;
  result.checks.push(
    { id: 'no-map-files', label: '发布目录不含 .map 文件', ok: noMapFiles, detail: noMapFiles ? 'dist 中无映射文件' : `发现 ${result.mapFiles.length} 个: ${result.mapFiles.slice(0, 3).join(', ')}` },
    { id: 'no-mapping-directive', label: 'JS/CSS/HTML 不含 sourceMappingURL 指令', ok: noDirectives, detail: noDirectives ? '无映射引用' : `发现 ${result.directiveCount} 处指令（内联 ${result.inlineCount}）` },
    { id: 'no-secret', label: '产物不含敏感密钥特征', ok: noSecrets, detail: noSecrets ? '未检出密钥' : `检出 ${secretCount} 处密钥命中` },
  );

  if (meta.internalMapDir) {
    const manifestAbs = path.join(repoRoot, meta.internalMapDir, 'manifest.json');
    const manifestOk = fs.existsSync(manifestAbs);
    let mapCount = 0;
    if (manifestOk) {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestAbs, 'utf8')) as { maps?: unknown[] };
        mapCount = manifest.maps?.length ?? 0;
      } catch {
        /* ignore */
      }
    }
    result.checks.push({
      id: 'internal-map-isolated',
      label: '内部映射已离线隔离并生成 manifest',
      ok: manifestOk && mapCount > 0,
      detail: manifestOk ? `${meta.internalMapDir}/manifest.json 记录 ${mapCount} 个内部映射` : `缺少 ${meta.internalMapDir}/manifest.json`,
    });
    if (noMapFiles && noDirectives && noSecrets && manifestOk) {
      result.findings.push(
        makeFinding('COMPLIANT_CLEAN', `${meta.id}:baseline`, {
          severity: 'info',
          title: '合规基线静态检查全部通过',
          detail: 'dist 中无 .map、无 sourceMappingURL 指令、无密钥特征；对应映射已离线保存于 internal-maps，可用于授权的离线堆栈还原。',
          file: meta.distDir,
        }),
      );
    }
  }

  return result;
}
