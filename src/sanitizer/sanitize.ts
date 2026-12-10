import { analyzeGraph, localName } from './graph';
import { SvgParseError, parseSvg } from './parser';
import { RiskLedger } from './risks';
import { createContext, reserveNames, transformElement, type SanitizeContext } from './transform';
import { DEFAULT_LIMITS, type SanitizeLimits, type SanitizeOptions, type SanitizeResult, type SanitizeStats } from './types';
import { escapeCssText, escapeText } from './serialize';
import { hashString, SVG_NS, SVG_NAMESPACES, XLINK_NS } from './util';

interface BuildNodeShape {
  name?: string;
  attrs?: Array<{ name: string; value: string }>;
  children?: BuildNodeShape[];
  text?: string;
  rawCss?: string;
}

const EMPTY_STATS = (): SanitizeStats => ({
  inputBytes: 0,
  outputBytes: 0,
  elementCount: 0,
  attributeCount: 0,
  droppedElements: 0,
  droppedAttributes: 0,
  rewrittenReferences: 0,
  styleRules: 0,
  styleDeclarationsRemoved: 0,
});

function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return text.length;
}

/** Strip the XML declaration; it is metadata, not content. */
function stripXmlDeclaration(input: string): { text: string; hadDeclaration: boolean } {
  const match = input.match(/^﻿?\s*<\?xml([^>]*?)\?>/i);
  if (!match) return { text: input.replace(/^[﻿]/, ''), hadDeclaration: false };
  return { text: input.slice(match[0].length), hadDeclaration: true };
}

function makeUid(input: string, requested?: string): string {
  if (requested && /^[A-Za-z0-9_-]{1,40}$/.test(requested)) return requested;
  const hash = hashString(input).toString(36);
  const salt = Math.floor(Math.random() * 0x7fffffff).toString(36);
  return `${hash}${salt}`.slice(0, 14);
}

/**
 * Parse untrusted SVG, allow-list elements/attributes, namespace every id,
 * class, keyframes name and internal reference, scope all CSS, dismantle
 * reference cycles, then re-serialize a standalone SVG document.
 *
 * Never throws: hostile or malformed input yields `ok: false` plus a full
 * structured risk report.
 */
export function sanitizeSvg(input: string, options: SanitizeOptions = {}): SanitizeResult {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const stats = EMPTY_STATS();
  stats.inputBytes = byteLength(input);
  const uid = makeUid(options.uid ?? input, options.uid);
  const ledger = new RiskLedger(limits);

  const blocked = (reason: string): SanitizeResult => ({
    ok: false,
    blockedReason: reason,
    svg: '',
    uid,
    risks: ledger.list(),
    stats,
    truncated: ledger.suppressedCount > 0,
  });

  if (stats.inputBytes > limits.maxInputBytes) {
    ledger.add('size-limit', {
      action: 'blocked',
      detail: `输入体积 ${Math.round(stats.inputBytes / 1024)} KiB 超过 ${Math.round(limits.maxInputBytes / 1024)} KiB 上限`,
      severity: 'high',
    });
    return blocked('文件体积超过安全上限，已拒绝载入');
  }
  if (!input.trim()) {
    ledger.add('malformed', { action: 'blocked', detail: '文件为空', severity: 'high' });
    return blocked('文件为空');
  }

  const { text: body, hadDeclaration } = stripXmlDeclaration(input);

  let parsed: ReturnType<typeof parseSvg>;
  try {
    parsed = parseSvg(body, limits);
  } catch (error) {
    const message = error instanceof SvgParseError ? error.message : 'XML 解析失败';
    const isLimit = /超过上限/.test(message);
    ledger.add(isLimit ? 'size-limit' : 'malformed', {
      action: 'blocked',
      detail: `文档无法安全解析：${message}`,
      snippet: error instanceof Error ? error.message : String(error),
      severity: 'high',
    });
    return blocked(`SVG 文档结构非法，已拒绝载入（${message}）`);
  }

  stats.elementCount = parsed.elementCount;
  stats.attributeCount = countAttributes(parsed.root);

  // ---- document-level findings -------------------------------------------
  if (parsed.doctype) {
    const hasInternalSubset = /\[[\s\S]*\]/.test(parsed.doctype);
    ledger.add('doctype-entity', {
      action: 'removed',
      detail: hasInternalSubset
        ? 'DOCTYPE 内部实体子集被剥离，实体引用不会被展开'
        : 'DOCTYPE 声明被剥离，禁止外部 DTD 加载',
      element: 'doctype',
      snippet: parsed.doctype.slice(0, 120),
      severity: 'high',
    });
  }
  if (parsed.hadCdata) {
    ledger.add('cdata', {
      action: 'neutralized',
      detail: 'CDATA 段已按文本节点转义输出，无法借 CDATA 结束符逃逸',
      element: 'cdata',
      severity: 'low',
    });
  }
  if (parsed.hadPI) {
    ledger.add('processing-instruction', {
      action: 'removed',
      detail: '文档中的处理指令被剥离',
      element: 'processing-instruction',
      severity: 'medium',
    });
  }
  if (parsed.hadComment) {
    // Conditional comments are an old IE vector; all comments go, and the
    // finding is tracked so submitters know markup was altered.
    ledger.add('comment-injection', {
      action: 'removed',
      detail: 'XML 注释被剥离（条件注释/注释内脚本无法生效）',
      element: 'comment',
      severity: 'low',
    });
  }
  const obfuscated = findEncodedScheme(body);
  if (obfuscated) {
    ledger.add('encoding-obfuscation', {
      action: 'neutralized',
      detail: '检测到实体/控制字符拼接的危险协议，已按明文协议处理',
      element: 'attribute',
      severity: 'high',
      snippet: obfuscated,
    });
  }
  if (parsed.duplicateAttributes.length) {
    ledger.add('malformed', {
      action: 'rewritten',
      detail: `重复或未加引号的属性已去重/规范化（${parsed.duplicateAttributes.length} 处）`,
      element: 'attribute',
      severity: 'medium',
      snippet: parsed.duplicateAttributes.slice(0, 6).join(', '),
    });
  }
  if (hadDeclaration || parsed.xmlDeclaration) {
    ledger.add('xml-declaration', {
      action: 'removed',
      detail: 'XML 声明被剥离（版本/编码/独立声明属于元数据）',
      element: 'xml',
      severity: 'info',
    });
  }

  const rootNode = parsed.root;
  if (localName(rootNode) !== 'svg') {
    ledger.add('non-svg-root', {
      action: 'blocked',
      detail: `<${localName(rootNode)}> 不是合法的 SVG 根节点`,
      element: localName(rootNode),
      severity: 'high',
      snippet: rootNode.name,
    });
    return blocked('根节点不是 <svg>，已拒绝载入');
  }
  const rootNs = rootNode.attrs.find((a) => a.name.toLowerCase() === 'xmlns')?.value.trim();
  if (rootNs && !SVG_NAMESPACES.has(rootNs)) {
    ledger.add('namespace', {
      action: 'blocked',
      detail: `根节点命名空间 ${rootNs} 不是 SVG 命名空间`,
      element: 'svg',
      attribute: 'xmlns',
      severity: 'high',
      snippet: rootNs,
    });
    return blocked('根节点未声明 SVG 命名空间，已拒绝载入');
  }

  // ---- duplicate ids / malformed markup ----------------------------------
  reportDuplicateIds(rootNode, ledger);
  reportMalformedMarkup(body, ledger, parsed.maxDepth, limits);

  // ---- reference graph: cycles & expansion bombs -------------------------
  const graph = analyzeGraph(rootNode, ledger, limits);
  stats.rewrittenReferences += graph.cycleIds.size + graph.expansionIds.size;

  const ctx = createContext(uid, ledger, limits, stats);
  ctx.cycleIds = graph.cycleIds;
  ctx.expansionIds = graph.expansionIds;
  reserveNames(rootNode, ctx);

  // ---- transform ---------------------------------------------------------
  const builtNodes = transformElement(rootNode, ctx);
  const root = builtNodes[0] as BuildNodeShape | undefined;
  if (!root || root.name !== 'svg' || !root.children) {
    ledger.add('malformed', {
      action: 'blocked',
      detail: '净化后未保留有效的 SVG 根元素',
      severity: 'high',
    });
    return blocked('净化后没有可渲染的 SVG 内容');
  }

  // ---- serialize ---------------------------------------------------------
  const serialized = serializeRoot(root, ctx, uid);
  stats.outputBytes = byteLength(serialized);
  if (stats.outputBytes > Math.max(stats.inputBytes * 3, 512 * 1024)) {
    ledger.add('size-limit', {
      action: 'blocked',
      detail: '净化后体积异常增长，已拒绝输出',
      severity: 'high',
    });
    return { ...blocked('净化后体积异常增长'), svg: '' };
  }
  stats.droppedElements = countBuilt(root);
  stats.droppedElements = Math.max(0, stats.elementCount - countBuilt(root));
  stats.droppedAttributes = Math.max(0, stats.attributeCount - countBuiltAttributes(root));

  return {
    ok: true,
    svg: serialized,
    uid,
    risks: ledger.list(),
    stats,
    truncated: ledger.suppressedCount > 0,
  };
}

/** Detect entity/control-char obfuscation of a dangerous scheme in raw markup. */
function findEncodedScheme(body: string): string | null {
  // Two shapes: a fully entity-encoded scheme (`&#106;avascript:`) and a
  // scheme whose first letters are numeric-entity encoded (`jav&#x61;script:`).
  const encoded = body.match(/&(?:#[xX]?[0-9a-fA-F]+|amp|colon|tab|newline);(?:\s*&(?:#[xX]?[0-9a-fA-F]+|amp|colon|tab|newline);)*\s*(?:javascript|vbscript|script|data)/i);
  if (encoded) return encoded[0];
  const mixed = body.match(/jav&#(?:1[01][0-9]|0*[0-9]{2,3}|x[0-9a-fA-F]{2,4});(?:a|avascript)/i);
  if (mixed) return mixed[0];
  // A dangerous scheme split by a control character (`java\nscript:`).
  const control = body.match(/\b(?:java|vb)[\u0000-\u0008\u000b\u000c\u000e-\u001f]*(?:script|s)\b/i);
  return control ? control[0] : null;
}

/**
 * The tolerant XML reader repairs some markup that a strict parser would
 * reject (unquoted attributes, stray `</x >` spacing). Those repairs still
 * change the document's meaning, so they are reported before rendering.
 */
function reportMalformedMarkup(body: string, ledger: RiskLedger, parsedDepth: number, limits: SanitizeLimits): void {
  if (parsedDepth >= Math.floor(limits.maxDepth * 0.7)) {
    ledger.add('nesting-depth', {
      action: 'neutralized',
      detail: `嵌套深度 ${parsedDepth} 层已接近上限，深层结构已被渲染器限制`,
      element: 'nesting',
      severity: 'medium',
    });
  }
  const spacedClose = body.match(/<\/[A-Za-z_:][-\w:.]*\s+>/);
  if (spacedClose) {
    ledger.add('malformed', {
      action: 'rewritten',
      detail: '结束标签内存在多余空白（已规范化）',
      element: 'tag',
      severity: 'low',
      snippet: spacedClose[0],
    });
  }
  const strayAttributes = body.match(/<[A-Za-z][^>]*\s[A-Za-z_:][-\w:.]*\s*(?=[>\/])/g);
  if (strayAttributes?.length) {
    ledger.add('malformed', {
      action: 'rewritten',
      detail: '存在未闭合的属性片段，已丢弃',
      element: 'attribute',
      severity: 'medium',
      snippet: strayAttributes[0],
    });
  }
}

function reportDuplicateIds(root: import('./parser').ParsedElement, ledger: RiskLedger): void {
  const seen = new Map<string, number>();
  const visit = (node: import('./parser').ParsedElement): void => {
    const id = node.attrs.find((a) => a.name.toLowerCase() === 'id')?.value.trim();
    if (id) seen.set(id, (seen.get(id) ?? 0) + 1);
    for (const child of node.children) if (child.type === 'element') visit(child);
  };
  visit(root);
  for (const [id, count] of seen) {
    if (count > 1) {
      ledger.add('duplicate-id', {
        action: 'rewritten',
        detail: `文档内 id="${id}" 重复出现 ${count} 次，已通过命名空间前缀区分`,
        element: 'id',
        attribute: 'id',
        severity: 'medium',
        snippet: id,
      });
    }
  }
}

function countAttributes(node: import('./parser').ParsedElement): number {
  let count = node.attrs.length;
  for (const child of node.children) if (child.type === 'element') count += countAttributes(child);
  return count;
}

function countBuilt(node: BuildNodeShape): number {
  let count = 1;
  for (const child of node.children ?? []) {
    if (child.name) count += countBuilt(child);
  }
  return count;
}

function countBuiltAttributes(node: BuildNodeShape): number {
  let count = node.attrs?.length ?? 0;
  for (const child of node.children ?? []) {
    if (child.name) count += countBuiltAttributes(child);
  }
  return count;
}

function serializeRoot(root: BuildNodeShape, ctx: SanitizeContext, uid: string): string {
  const attrs = (root.attrs ?? []).filter((attr) => attr.name !== 'xmlns:xlink' && attr.name !== 'xmlns');
  const hasViewBox = attrs.some((a) => a.name.toLowerCase() === 'viewbox');
  if (!hasViewBox) {
    const width = attrs.find((a) => a.name === 'width')?.value;
    const height = attrs.find((a) => a.name === 'height')?.value;
    const w = width?.match(/^[0-9.]+/)?.[0];
    const h = height?.match(/^[0-9.]+/)?.[0];
    if (w && h) attrs.push({ name: 'viewBox', value: `0 0 ${w} ${h}` });
  }
  const finalAttrs = [
    { name: 'xmlns', value: SVG_NS },
    ...attrs,
    { name: 'xmlns:xlink', value: XLINK_NS },
    { name: 'data-sanitized-svg', value: uid },
    { name: 'id', value: ctx.rootId },
  ];
  return serialize(root.name ?? 'svg', finalAttrs, root.children ?? [], 0);
}

function serialize(
  name: string,
  attrs: Array<{ name: string; value: string }>,
  children: BuildNodeShape[],
  depth: number,
): string {
  if (depth > 128) return '';
  let out = `<${name}`;
  for (const attr of attrs) out += ` ${attr.name}="${escapeAttributeValue(attr.value)}"`;
  if (children.length === 0) return `${out}/>`;
  out += '>';
  for (const child of children) {
    if (typeof child.rawCss === 'string') out += escapeCssText(child.rawCss);
    else if (typeof child.text === 'string') out += escapeText(child.text);
    else if (typeof child.name === 'string') out += serialize(child.name, child.attrs ?? [], child.children ?? [], depth + 1);
  }
  return `${out}</${name}>`;
}

function escapeAttributeValue(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
