import { decodeEntities } from './util';

export interface ParsedAttribute {
  name: string;
  value: string;
  /** Original value before entity decoding (for audit snippets). */
  raw: string;
}

export interface ParsedElement {
  type: 'element';
  name: string;
  attrs: ParsedAttribute[];
  children: ParsedNode[];
  /** Depth from the root (root = 0). */
  depth: number;
}

export interface ParsedText {
  type: 'text';
  value: string;
  cdata: boolean;
}

export interface ParsedPI {
  type: 'pi';
  target: string;
  value: string;
}

export type ParsedNode = ParsedElement | ParsedText | ParsedPI;

export interface ParseResult {
  root: ParsedElement;
  xmlDeclaration: string | null;
  doctype: string | null;
  hadCdata: boolean;
  hadPI: boolean;
  hadComment: boolean;
  duplicateAttributes: string[];
  elementCount: number;
  maxDepth: number;
  /** Raw markup of the parsed document (for audit only). */
  source: string;
}

export class SvgParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SvgParseError';
  }
}

export interface ParseLimits {
  maxElements: number;
  maxDepth: number;
  maxAttributesPerElement: number;
}

const NAME_START = /[A-Za-z_:]/;
const NAME_CHAR = /[A-Za-z0-9_:.\-]/;

class Scanner {
  pos = 0;
  constructor(public readonly text: string) {}
  get done(): boolean {
    return this.pos >= this.text.length;
  }
  peek(offset = 0): string {
    return this.text[this.pos + offset] ?? '';
  }
  startsWith(token: string, caseInsensitive = false): boolean {
    const slice = this.text.slice(this.pos, this.pos + token.length);
    return caseInsensitive ? slice.toLowerCase() === token.toLowerCase() : slice === token;
  }
  indexOf(token: string, from = this.pos): number {
    return this.text.indexOf(token, from);
  }
}

function skipWhitespace(s: Scanner): void {
  while (!s.done && /[\t\n\r ]/.test(s.peek())) s.pos++;
}

function readName(s: Scanner): string {
  if (!NAME_START.test(s.peek())) return '';
  let name = '';
  while (!s.done && NAME_CHAR.test(s.peek())) {
    name += s.peek();
    s.pos++;
  }
  return name;
}

function readAttributeValue(s: Scanner): { raw: string; quoted: boolean } | null {
  const quote = s.peek();
  if (quote === '"' || quote === "'") {
    const end = s.text.indexOf(quote, s.pos + 1);
    if (end < 0) throw new SvgParseError('属性值缺少结束引号');
    const raw = s.text.slice(s.pos + 1, end);
    s.pos = end + 1;
    return { raw, quoted: true };
  }
  // Unquoted value: tolerated so more malformed inputs can be reported safely.
  let raw = '';
  while (!s.done && !/[\t\n\r />]/.test(s.peek())) {
    raw += s.peek();
    s.pos++;
  }
  return raw ? { raw, quoted: false } : null;
}

export function parseSvg(input: string, limits: ParseLimits): ParseResult {
  const s = new Scanner(input);
  const duplicateAttributes: string[] = [];
  let doctype: string | null = null;
  let hadCdata = false;
  let hadPI = false;
  let hadComment = false;
  let elementCount = 0;
  let maxDepth = 0;
  let xmlDeclaration: string | null = null;

  const rootHolder: ParsedNode[] = [];
  let rootStarted = false;
  const stack: ParsedElement[] = [];

  const currentContainer = (): ParsedNode[] => (stack.length ? stack[stack.length - 1].children : rootHolder);

  const addText = (value: string, cdata: boolean): void => {
    if (cdata) hadCdata = true;
    const container = currentContainer();
    const last = container[container.length - 1];
    if (last && last.type === 'text') {
      last.value += value;
      last.cdata = last.cdata || cdata;
      return;
    }
    container.push({ type: 'text', value, cdata });
  };

  while (!s.done) {
    if (s.peek() !== '<') {
      const next = s.indexOf('<');
      const end = next < 0 ? s.text.length : next;
      addText(decodeEntities(s.text.slice(s.pos, end)), false);
      s.pos = end;
      continue;
    }

    if (s.startsWith('<!--')) {
      const end = s.indexOf('-->', s.pos + 4);
      if (end < 0) throw new SvgParseError('注释未闭合');
      hadComment = true;
      s.pos = end + 3;
      continue;
    }

    if (s.startsWith('<![CDATA[')) {
      const end = s.indexOf(']]>', s.pos + 9);
      if (end < 0) throw new SvgParseError('CDATA 段未闭合');
      hadCdata = true;
      addText(s.text.slice(s.pos + 9, end), true);
      s.pos = end + 3;
      continue;
    }

    if (s.startsWith('<!DOCTYPE', true) || s.startsWith('<!doctype', true)) {
      let depth = 0;
      let idx = s.pos + 9;
      let end = -1;
      while (idx < s.text.length) {
        const ch = s.text[idx];
        if (ch === '[') depth++;
        else if (ch === ']') depth--;
        else if (ch === '>' && depth <= 0) {
          end = idx;
          break;
        }
        idx++;
      }
      if (end < 0) throw new SvgParseError('DOCTYPE 未闭合');
      doctype = s.text.slice(s.pos, end + 1);
      s.pos = end + 1;
      continue;
    }

    if (s.startsWith('<?')) {
      const end = s.indexOf('?>', s.pos + 2);
      if (end < 0) throw new SvgParseError('处理指令未闭合');
      const body = s.text.slice(s.pos + 2, end);
      const target = body.match(/^[^\t\n\r ]+/)?.[0] ?? '';
      hadPI = true;
      currentContainer().push({ type: 'pi', target, value: body.slice(target.length).trim() });
      s.pos = end + 2;
      continue;
    }

    if (s.startsWith('</')) {
      s.pos += 2;
      const name = readName(s);
      skipWhitespace(s);
      if (s.peek() !== '>') throw new SvgParseError(`结束标签 </${name || '?'} 格式错误`);
      s.pos++;
      if (!name) throw new SvgParseError('结束标签缺少名称');
      const open = stack.pop();
      if (!open) throw new SvgParseError(`多余的结束标签 </${name}>`);
      if (open.name.toLowerCase() !== name.toLowerCase()) {
        throw new SvgParseError(`标签未正确闭合：<${open.name}> 与 </${name}>`);
      }
      continue;
    }

    // Start tag.
    s.pos++;
    const name = readName(s);
    if (!name) throw new SvgParseError('起始标签缺少名称');
    if (stack.length === 0 && rootStarted) {
      // A second root element at the top level.
      throw new SvgParseError('文档包含多个根节点');
    }
    if (stack.length === 0) rootStarted = true;
    elementCount++;
    if (elementCount > limits.maxElements) throw new SvgParseError('元素数量超过上限');
    const depth = stack.length;
    if (depth > limits.maxDepth) throw new SvgParseError('嵌套深度超过上限');
    maxDepth = Math.max(maxDepth, depth);

    const attrs: ParsedAttribute[] = [];
    const seen = new Set<string>();
    let selfClosing = false;
    for (;;) {
      skipWhitespace(s);
      if (s.done) throw new SvgParseError(`<${name}> 标签未闭合`);
      if (s.peek() === '/') {
        s.pos++;
        if (s.peek() !== '>') throw new SvgParseError(`<${name}/ 标签格式错误`);
        selfClosing = true;
        s.pos++;
        break;
      }
      if (s.peek() === '>') {
        s.pos++;
        break;
      }
      const attrName = readName(s);
      if (!attrName) throw new SvgParseError(`<${name}> 标签属性名非法`);
      if (attrs.length >= limits.maxAttributesPerElement) throw new SvgParseError(`<${name}> 属性数量超过上限`);
      skipWhitespace(s);
      let value = '';
      let quoted = true;
      if (s.peek() === '=') {
        s.pos++;
        skipWhitespace(s);
        const parsed = readAttributeValue(s);
        if (!parsed) throw new SvgParseError(`<${name} ${attrName}> 属性值缺失`);
        value = parsed.raw;
        quoted = parsed.quoted;
      }
      const raw = value;
      if (!quoted) {
        // Unquoted values are accepted; the markup is flagged as malformed later.
        duplicateAttributes.push(`unquoted:${name}:${attrName}`);
      }
      const key = attrName.toLowerCase();
      if (seen.has(key)) {
        duplicateAttributes.push(`${name}#${attrName}`);
      }
      seen.add(key);
      attrs.push({ name: attrName, value: decodeEntities(value), raw });
    }

    const element: ParsedElement = { type: 'element', name, attrs, children: [], depth };
    if (stack.length === 0) rootHolder.push(element);
    else stack[stack.length - 1].children.push(element);
    if (!selfClosing) stack.push(element);
  }

  if (stack.length > 0) throw new SvgParseError(`标签 <${stack[stack.length - 1].name}> 未闭合`);
  const roots = rootHolder.filter((node) => node.type === 'element');
  const root = roots[0];
  if (!root || root.type !== 'element') throw new SvgParseError('文档缺少根元素');
  if (roots.length > 1) throw new SvgParseError('文档包含多个根节点');

  return {
    root,
    xmlDeclaration,
    doctype,
    hadCdata,
    hadPI,
    hadComment,
    duplicateAttributes,
    elementCount,
    maxDepth,
    source: input,
  };
}
