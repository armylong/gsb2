/**
 * 打包产物合规检查器（发版门禁）。
 *
 * 三类必查项（对应任务要求 3）：
 *  A. 残留内联执行点：HTML 无 src 的 <script>、on* 事件属性、style= 属性、<style> 块、javascript: URI；
 *  B. 危险求值调用：基于 TypeScript AST 识别 eval(...)、new Function(...) / Function(...)、
 *     setTimeout/setInterval 字符串首参；附带 createElement('script')、innerHTML 赋值、document.write 等 sink；
 *  C. 未纳入授权的资源引用：HTML/CSS/JS 中所有 http(s)/协议相对/data/blob 引用，
 *     与配置中的 authorizedExternalHosts 比对（合规产物只允许同源相对引用）。
 *
 * 支持按目标配置例外（仅用于需求 4 的受控注入演练 chunk，且必须显式写明理由与规则范围）。
 *
 * 用法：
 *   node tools/check-artifacts.js --config config/compliance-check.json --target all
 *   node tools/check-artifacts.js --root dist/app
 *   node tools/check-artifacts.js --config ... --target compliant-app --format json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { listFilesRecursive } from './build-utils.js';

export type Severity = 'error' | 'warning' | 'info';
export type FindingFamily = 'inline-execution' | 'dangerous-eval' | 'unauthorized-reference' | 'hardening';

export interface Finding {
  ruleId: string;
  severity: Severity;
  family: FindingFamily;
  file: string;
  line: number;
  column: number;
  message: string;
  evidence?: string;
  approved?: boolean;
  exceptionReason?: string;
}

export interface ExceptionRule {
  filePattern: string;
  rules?: string[];
  reason: string;
}

export interface TargetConfig {
  name: string;
  displayName?: string;
  root: string;
  expectClean?: boolean;
  exceptions?: ExceptionRule[];
  expectRuleGroups?: string[];
}

export interface CheckConfig {
  version: number;
  csp?: { strictHeader?: string; authorizedExternalHosts?: string[] };
  ruleGroups?: Record<string, string[]>;
  targets: TargetConfig[];
}

export interface TargetResult {
  name: string;
  displayName: string;
  root: string;
  scannedFiles: number;
  findings: Finding[];
  blockingCount: number;
  approvedCount: number;
  coverage?: Record<string, boolean>;
  pass: boolean;
  gateMode: 'clean' | 'expect-findings';
}

const TEXT_EXT = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.css']);

function lineOfIndex(code: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < code.length; i += 1) {
    if (code[i] === '\n') line += 1;
  }
  return line;
}

function snippet(text: string, max = 100): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

/** 简易 glob：支持 ** 与 * （相对路径以 / 分隔）。 */
export function globToRegExp(pattern: string): RegExp {
  let re = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        re += '.*';
        i += 1;
        if (pattern[i + 1] === '/') i += 1;
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('.+^$(){}|[]\\'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  return new RegExp(re + '$');
}

function isAuthorizedUrl(rawUrl: string, authorizedHosts: string[]): boolean {
  const u = rawUrl.trim();
  if (!u) return true;
  if (/^(https?:)?\/\//i.test(u)) {
    let host = '';
    try {
      host = new URL(u.startsWith('//') ? `https:${u}` : u).host.toLowerCase();
    } catch {
      return false;
    }
    return authorizedHosts.some((allowed) => {
      const a = allowed.toLowerCase();
      return host === a || host.endsWith(`.${a}`);
    });
  }
  // 相对路径、根路径、协议相对之外的同文档引用均视为同源。
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) {
    // data:/blob:/javascript:/mailto: 等非 http 协议：默认不授权（由各规则另行定性）。
    return false;
  }
  return true;
}

interface UrlCheckContext {
  file: string;
  authorizedHosts: string[];
}

function urlFinding(
  rawUrl: string,
  ctx: UrlCheckContext,
  line: number,
  column: number,
  ruleId: string,
): Finding | null {
  const u = rawUrl.trim().replace(/&amp;/g, '&');
  if (!u || u.startsWith('#') || u.startsWith('mailto:') || u.startsWith('tel:') || u.startsWith('about:')) {
    return null;
  }
  if (isAuthorizedUrl(u, ctx.authorizedHosts)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(u)?.[1]?.toLowerCase() ?? 'relative';
  return {
    ruleId,
    severity: 'error',
    family: 'unauthorized-reference',
    file: ctx.file,
    line,
    column,
    message: `未纳入授权的资源引用（${scheme}）：${snippet(u, 160)}；合规策略仅允许同源资源`,
    evidence: u,
  };
}

// ---------------------------------------------------------------------------
// JavaScript / TypeScript 源码 AST 扫描
// ---------------------------------------------------------------------------

function isPropertyAccess(node: ts.Node, name: string): node is ts.PropertyAccessExpression {
  return ts.isPropertyAccessExpression(node) && node.name.text === name;
}

function identifierName(node: ts.Node | undefined): string | null {
  if (node && ts.isIdentifier(node)) return node.text;
  return null;
}

export function scanJsSource(
  code: string,
  file: string,
  authorizedHosts: string[],
  lineOffset = 0,
): Finding[] {
  const findings: Finding[] = [];
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);

  const loc = (node: ts.Node): { line: number; column: number } => {
    const p = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return { line: lineOffset + p.line + 1, column: p.character + 1 };
  };
  const push = (f: Omit<Finding, 'file'> & { file?: string }): void => {
    findings.push({ file, ...f } as Finding);
  };

  const checkUrlString = (text: string, node: ts.Node, ruleId: string): void => {
    if (!/^(https?:)?\/\//i.test(text) && !/^data:|^blob:/i.test(text)) return;
    const { line, column } = loc(node);
    const f = urlFinding(text, { file, authorizedHosts }, line, column, ruleId);
    if (f) findings.push(f);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;

      // eval(...)
      if (ts.isIdentifier(callee) && callee.text === 'eval') {
        const { line, column } = loc(node);
        push({
          ruleId: 'js-eval-call',
          severity: 'error',
          family: 'dangerous-eval',
          line,
          column,
          message: '发现 eval() 动态求值调用；严格 CSP（无 unsafe-eval）将直接阻断',
          evidence: snippet(code.slice(node.getStart(sf), node.getEnd())),
        });
      }

      // Function(...) 直接调用
      if (ts.isIdentifier(callee) && callee.text === 'Function') {
        const { line, column } = loc(node);
        push({
          ruleId: 'js-function-ctor',
          severity: 'error',
          family: 'dangerous-eval',
          line,
          column,
          message: '发现 Function(...) 动态函数构造；严格 CSP（无 unsafe-eval）将直接阻断',
          evidence: snippet(code.slice(node.getStart(sf), node.getEnd())),
        });
      }

      // setTimeout / setInterval 使用字符串首参 => 隐式 eval
      const timerName = identifierName(callee);
      if ((timerName === 'setTimeout' || timerName === 'setInterval') && node.arguments[0]) {
        const first = node.arguments[0];
        if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) {
          const { line, column } = loc(node);
          push({
            ruleId: 'js-timer-string-eval',
            severity: 'error',
            family: 'dangerous-eval',
            line,
            column,
            message: `${timerName}() 使用字符串首参，等价于动态求值；严格 CSP 将阻断`,
            evidence: snippet(first.text),
          });
        }
      }

      // document.createElement('script')
      if (
        isPropertyAccess(callee, 'createElement') &&
        node.arguments[0] &&
        (ts.isStringLiteral(node.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(node.arguments[0])) &&
        node.arguments[0].text.toLowerCase() === 'script'
      ) {
        const { line, column } = loc(node);
        push({
          ruleId: 'js-dynamic-script-create',
          severity: 'warning',
          family: 'inline-execution',
          line,
          column,
          message: "动态创建 <script> 节点；若写入内联体或跨源 src，会被严格 CSP 阻断并上报",
          evidence: snippet(code.slice(node.getStart(sf), node.getEnd())),
        });
      }

      // document.write(...)
      if (isPropertyAccess(callee, 'write') && ts.isIdentifier(callee.expression) && callee.expression.text === 'document') {
        const { line, column } = loc(node);
        push({
          ruleId: 'js-document-write',
          severity: 'warning',
          family: 'hardening',
          line,
          column,
          message: '使用 document.write，老旧阻塞式写入模式，建议改为安全 DOM API',
        });
      }

      // 动态 import('https://...')
      if (callee.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        checkUrlString(node.arguments[0].text, node.arguments[0], 'js-unauthorized-url');
      }

      // fetch('http...') 等调用中的 URL 字符串
      for (const arg of node.arguments) {
        if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) checkUrlString(arg.text, arg, 'js-unauthorized-url');
      }
    }

    if (ts.isNewExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'Function') {
        const { line, column } = loc(node);
        push({
          ruleId: 'js-function-ctor',
          severity: 'error',
          family: 'dangerous-eval',
          line,
          column,
          message: '发现 new Function(...) 动态求值模板构造；严格 CSP（无 unsafe-eval）将直接阻断',
          evidence: snippet(code.slice(node.getStart(sf), node.getEnd())),
        });
      }
      // new Image('https://...')
      for (const arg of node.arguments ?? []) {
        if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) checkUrlString(arg.text, arg, 'js-unauthorized-url');
      }
    }

    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      checkUrlString(node.text, node, 'js-unauthorized-url');
      if (node.text.trimStart().toLowerCase().startsWith('javascript:')) {
        const { line, column } = loc(node);
        push({
          ruleId: 'js-javascript-uri',
          severity: 'error',
          family: 'inline-execution',
          line,
          column,
          message: 'JS 源码中出现 javascript: URI 字符串，属于内联执行点',
          evidence: snippet(node.text),
        });
      }
    }

    // element.innerHTML = ... （XSS sink；合规代码应使用 textContent / 安全模板）
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'innerHTML'
    ) {
      const { line, column } = loc(node);
      push({
        ruleId: 'js-html-sink',
        severity: 'warning',
        family: 'hardening',
        line,
        column,
        message: '对 innerHTML 赋值：存在注入面，应使用 textContent / createElement 或受信模板',
        evidence: snippet(code.slice(node.getStart(sf), node.getEnd())),
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return findings;
}

// ---------------------------------------------------------------------------
// HTML / CSS 扫描
// ---------------------------------------------------------------------------

const EVENT_ATTR_RE = /\bon([a-z]{2,20})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const STYLE_ATTR_RE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const ATTR_URL_RE = /\b(?:src|href|poster|data|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const JS_URI_RE = /\b(?:src|href|action|formaction)\s*=\s*(?:"|')\s*javascript:/gi;
const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const STYLE_BLOCK_RE = /<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi;
const TAG_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

function attrValue(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = attrs.match(re);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function maskTagBodies(html: string): string {
  // 把 script/style 标签体替换为等长空白（保留换行与标签），避免把脚本里的
  // 形如 onclick= 的字符串误判为 HTML 属性；标签本身仍由各自专用规则扫描。
  return html.replace(TAG_RE, (whole) => {
    const openEnd = whole.indexOf('>') + 1;
    const closeStart = whole.lastIndexOf('</');
    const open = whole.slice(0, openEnd);
    const body = whole.slice(openEnd, closeStart);
    const close = whole.slice(closeStart);
    return open + body.replace(/[^\n]/g, ' ') + close;
  });
}

export function scanHtmlFile(code: string, file: string, authorizedHosts: string[]): Finding[] {
  const findings: Finding[] = [];
  const masked = maskTagBodies(code);

  // 1) 内联 <script> 块 + 其中的危险求值
  let m: RegExpExecArray | null;
  SCRIPT_TAG_RE.lastIndex = 0;
  while ((m = SCRIPT_TAG_RE.exec(code)) !== null) {
    const tagStart = m.index;
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    const src = attrValue(attrs, 'src');
    const type = (attrValue(attrs, 'type') ?? '').toLowerCase();
    const bodyStart = tagStart + m[0].indexOf('>') + 1;
    const bodyLine = lineOfIndex(code, bodyStart);

    if (src !== null && src.trim() !== '') {
      const f = urlFinding(src, { file, authorizedHosts }, lineOfIndex(code, tagStart), 1, 'html-unauthorized-ref');
      if (f) findings.push(f);
      continue;
    }
    if (type === 'application/json' || type === 'application/ld+json' || type === 'importmap' || type.startsWith('text/x-')) {
      continue; // 非可执行数据块
    }

    findings.push({
      ruleId: 'html-inline-script',
      severity: 'error',
      family: 'inline-execution',
      file,
      line: lineOfIndex(code, tagStart),
      column: 1,
      message: 'HTML 中存在无 src 的内联 <script>；严格 CSP（script-src \'self\'）将阻止其执行并上报',
      evidence: snippet(body),
    });
    // 内联脚本体内的 eval / Function 等同样要查（老旧产物的典型残留）。
    findings.push(...scanJsSource(body, `${file}#inline-script`, authorizedHosts, bodyLine - 1));
  }

  // 2) <style> 块
  STYLE_BLOCK_RE.lastIndex = 0;
  while ((m = STYLE_BLOCK_RE.exec(code)) !== null) {
    const tagStart = m.index;
    const body = m[2] ?? '';
    findings.push({
      ruleId: 'html-style-block',
      severity: 'error',
      family: 'inline-execution',
      file,
      line: lineOfIndex(code, tagStart),
      column: 1,
      message: 'HTML 中存在内联 <style> 块；严格 CSP（style-src \'self\'）将阻止其应用并上报',
      evidence: snippet(body),
    });
    findings.push(...scanCssSource(body, file, authorizedHosts, lineOfIndex(code, m.index + m[0].indexOf('>') + 1) - 1));
  }

  // 3) 事件属性 / style 属性 / javascript: URI / 资源引用（在掩码后的标签上扫描）
  EVENT_ATTR_RE.lastIndex = 0;
  while ((m = EVENT_ATTR_RE.exec(masked)) !== null) {
    const eventName = m[1] ?? 'unknown';
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    findings.push({
      ruleId: 'html-inline-event',
      severity: 'error',
      family: 'inline-execution',
      file,
      line: lineOfIndex(masked, m.index),
      column: m.index - masked.lastIndexOf('\n', m.index) + 1,
      message: `发现内联事件处理器属性 on${eventName}=...；严格 CSP 将拒绝编译并上报`,
      evidence: snippet(value),
    });
  }

  STYLE_ATTR_RE.lastIndex = 0;
  while ((m = STYLE_ATTR_RE.exec(masked)) !== null) {
    const value = m[1] ?? m[2] ?? m[3] ?? '';
    findings.push({
      ruleId: 'html-inline-style-attr',
      severity: 'error',
      family: 'inline-execution',
      file,
      line: lineOfIndex(masked, m.index),
      column: m.index - masked.lastIndexOf('\n', m.index) + 1,
      message: '发现 style="..." 内联样式属性；严格 CSP（style-src \'self\'）将阻止其生效并上报',
      evidence: snippet(value),
    });
  }

  JS_URI_RE.lastIndex = 0;
  while ((m = JS_URI_RE.exec(masked)) !== null) {
    findings.push({
      ruleId: 'html-javascript-uri',
      severity: 'error',
      family: 'inline-execution',
      file,
      line: lineOfIndex(masked, m.index),
      column: 1,
      message: '发现 javascript: URI 执行点；严格 CSP 将阻断',
      evidence: snippet(m[0]),
    });
  }

  ATTR_URL_RE.lastIndex = 0;
  while ((m = ATTR_URL_RE.exec(masked)) !== null) {
    const value = m[1] ?? m[2] ?? m[3] ?? '';
    const f = urlFinding(value, { file, authorizedHosts }, lineOfIndex(masked, m.index), 1, 'html-unauthorized-ref');
    if (f) findings.push(f);
  }

  return findings;
}

const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]+))\s*\)/gi;
const CSS_IMPORT_RE = /@import\s+(?:"([^"]*)"|'([^']*)'|([^;\s]+))/gi;

export function scanCssSource(code: string, file: string, authorizedHosts: string[], lineOffset = 0): Finding[] {
  const findings: Finding[] = [];
  const collect = (re: RegExp, ruleId: string): void => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(code)) !== null) {
      const value = m[1] ?? m[2] ?? m[3] ?? '';
      const line = lineOffset + lineOfIndex(code, m.index);
      const f = urlFinding(value, { file, authorizedHosts }, line, 1, ruleId);
      if (f) findings.push(f);
    }
  };
  collect(CSS_URL_RE, 'css-unauthorized-ref');
  collect(CSS_IMPORT_RE, 'css-unauthorized-ref');
  if (/expression\s*\(/i.test(code)) {
    const idx = code.search(/expression\s*\(/i);
    findings.push({
      ruleId: 'css-expression',
      severity: 'warning',
      family: 'hardening',
      file,
      line: lineOffset + lineOfIndex(code, idx),
      column: 1,
      message: 'CSS 中出现 IE expression() 动态求值残留',
    });
  }
  return findings;
}

// ---------------------------------------------------------------------------
// 目标扫描 + 例外处理 + 门禁判定
// ---------------------------------------------------------------------------

export function scanArtifactRoot(root: string, authorizedHosts: string[] = []): { files: number; findings: Finding[] } {
  const findings: Finding[] = [];
  const files = listFilesRecursive(root, (f) => TEXT_EXT.has(path.extname(f).toLowerCase()));
  for (const abs of files) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const code = fs.readFileSync(abs, 'utf8');
    const ext = path.extname(abs).toLowerCase();
    if (ext === '.html' || ext === '.htm') {
      findings.push(...scanHtmlFile(code, rel, authorizedHosts));
    } else if (ext === '.css') {
      findings.push(...scanCssSource(code, rel, authorizedHosts));
    } else {
      findings.push(...scanJsSource(code, rel, authorizedHosts));
    }
  }
  // 去重：同一规则在同一文件行号、同一证据（如 AST 访问与调用参数扫描重复命中）只保留一条。
  const seen = new Set<string>();
  const deduped = findings.filter((f) => {
    const key = `${f.ruleId}|${f.file}|${f.line}|${f.evidence ?? f.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // 排序：文件、行、规则
  deduped.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.ruleId.localeCompare(b.ruleId));
  return { files: files.length, findings: deduped };
}

function applyExceptions(findings: Finding[], exceptions: ExceptionRule[]): Finding[] {
  for (const f of findings) {
    for (const ex of exceptions) {
      if (!globToRegExp(ex.filePattern).test(f.file)) continue;
      if (ex.rules && ex.rules.length > 0 && !ex.rules.includes(f.ruleId)) continue;
      f.approved = true;
      f.exceptionReason = ex.reason;
      if (f.severity === 'error') f.severity = 'info'; // 已批准的演练点不再阻断门禁
      break;
    }
  }
  return findings;
}

export function evaluateTarget(target: TargetConfig, authorizedHosts: string[], ruleGroups?: Record<string, string[]>): TargetResult {
  const root = path.resolve(target.root);
  const { files, findings } = scanArtifactRoot(root, authorizedHosts);
  applyExceptions(findings, target.exceptions ?? []);

  const blockingCount = findings.filter((f) => !f.approved && f.severity === 'error').length;
  const approvedCount = findings.filter((f) => f.approved).length;

  let coverage: Record<string, boolean> | undefined;
  let pass: boolean;
  const gateMode: TargetResult['gateMode'] = target.expectClean === false ? 'expect-findings' : 'clean';

  if (gateMode === 'clean') {
    pass = blockingCount === 0;
  } else {
    coverage = {};
    for (const group of target.expectRuleGroups ?? []) {
      const ruleIds = ruleGroups?.[group] ?? [group];
      coverage[group] = findings.some((f) => ruleIds.includes(f.ruleId));
    }
    pass = Object.values(coverage).every(Boolean);
  }

  return {
    name: target.name,
    displayName: target.displayName ?? target.name,
    root,
    scannedFiles: files,
    findings,
    blockingCount,
    approvedCount,
    coverage,
    pass,
    gateMode,
  };
}

export function renderText(results: TargetResult[]): string {
  const out: string[] = [];
  for (const r of results) {
    out.push('');
    out.push(`━━━ 目标 ${r.displayName}（${r.name}）━━━`);
    out.push(`  根目录: ${r.root}`);
    out.push(`  扫描文本文件: ${r.scannedFiles}；发现项: ${r.findings.length}；阻断项: ${r.blockingCount}；已批准演练点: ${r.approvedCount}`);
    if (r.gateMode === 'expect-findings' && r.coverage) {
      for (const [group, ok] of Object.entries(r.coverage)) {
        out.push(`  冲突族检出 ${ok ? '✓' : '✗'} ${group}`);
      }
    }
    if (r.findings.length === 0) {
      out.push('  ✓ 未发现内联执行点 / 危险求值 / 未授权资源引用');
    }
    for (const f of r.findings) {
      const tag = f.approved ? 'APPROVED' : f.severity.toUpperCase();
      const loc = f.line > 0 ? `${f.file}:${f.line}:${f.column}` : f.file;
      out.push(`  [${tag}] ${f.ruleId} @ ${loc}`);
      out.push(`        ${f.message}`);
      if (f.evidence) out.push(`        证据: ${f.evidence}`);
      if (f.approved && f.exceptionReason) out.push(`        例外依据: ${f.exceptionReason}`);
    }
    out.push(`  门禁结论: ${r.pass ? 'PASS ✓' : 'FAIL ✗'}`);
  }
  out.push('');
  return out.join('\n');
}

function loadConfig(configPath: string): CheckConfig {
  const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as CheckConfig;
  if (!parsed.targets || !Array.isArray(parsed.targets)) throw new Error('配置缺少 targets');
  return parsed;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args.set(key, next);
        i += 1;
      } else args.set(key, true);
    }
  }
  const format = (args.get('format') as string) ?? 'text';

  // ---- 临时目录直扫模式 ----
  if (args.get('root')) {
    const root = path.resolve(args.get('root') as string);
    // 若同仓存在合规配置且该目录对应某个配置目标，则复用其授权源与例外登记。
    let exceptions: ExceptionRule[] = [];
    let hosts: string[] = [];
    let targetName = `adhoc:${path.basename(root)}`;
    const configPathAdhoc = path.resolve((args.get('config') as string) ?? 'config/compliance-check.json');
    if (fs.existsSync(configPathAdhoc)) {
      const adhocConfig = loadConfig(configPathAdhoc);
      hosts = adhocConfig.csp?.authorizedExternalHosts ?? [];
      const matched = adhocConfig.targets.find((t) => path.resolve(process.cwd(), t.root) === root);
      if (matched) {
        exceptions = matched.exceptions ?? [];
        targetName = matched.name;
      }
    }
    const result = evaluateTarget(
      { name: targetName, displayName: targetName, root, expectClean: true, exceptions },
      hosts,
    );
    if (format === 'json') process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else process.stdout.write(renderText([result]));
    process.exit(result.pass ? 0 : 1);
  }

  const configPath = path.resolve((args.get('config') as string) ?? 'config/compliance-check.json');
  const config = loadConfig(configPath);
  const targetSelector = (args.get('target') as string) ?? 'all';
  const hosts = config.csp?.authorizedExternalHosts ?? [];

  let targets = config.targets;
  if (targetSelector !== 'all') targets = targets.filter((t) => t.name === targetSelector);
  if (targets.length === 0) {
    console.error(`配置中找不到目标: ${targetSelector}`);
    process.exit(2);
  }
  // 配置中的相对 root 按运行目录（npm 脚本 / verify-all 均在仓库根执行）解析。
  const results = targets.map((t) =>
    evaluateTarget({ ...t, root: path.isAbsolute(t.root) ? t.root : path.resolve(process.cwd(), t.root) }, hosts, config.ruleGroups),
  );

  const gateDir = path.resolve(process.cwd(), '.runtime', 'check');
  fs.mkdirSync(gateDir, { recursive: true });
  const report = {
    generatedAt: new Date().toISOString(),
    config: configPath,
    cspHeader: config.csp?.strictHeader ?? null,
    results: results.map((r) => ({
      name: r.name,
      displayName: r.displayName,
      root: r.root,
      scannedFiles: r.scannedFiles,
      findingCount: r.findings.length,
      blockingCount: r.blockingCount,
      approvedCount: r.approvedCount,
      coverage: r.coverage ?? null,
      pass: r.pass,
      findings: r.findings,
    })),
    overallPass: results.every((r) => r.pass),
  };
  fs.writeFileSync(path.join(gateDir, 'gate-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (format === 'json') {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(renderText(results));
    console.log(`门禁 JSON 报告: ${path.join(gateDir, 'gate-report.json')}`);
    console.log(`总门禁: ${report.overallPass ? 'PASS ✓（合规产物零阻断，老旧产物冲突族全部检出）' : 'FAIL ✗'}`);
  }
  process.exit(report.overallPass ? 0 : 1);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[check-artifacts] 执行失败:', err);
    process.exit(2);
  });
}

export { main as runCheckerMain };
