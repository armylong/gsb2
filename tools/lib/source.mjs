import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';

// 读取业务源码，建立「行号 ↔ 字符偏移」索引，并抽取函数与 BUOY 功能标记。
// 报告按「源文件 + 功能标记」回查，因此文件名/产物位置在两版中不同也不影响对照。

const SRC_ROOT = 'src';

// 项目里所有业务源文件（不含样式）。由磁盘扫描得到，新增文件自动纳入。
export function listOriginalFiles(repoRoot) {
  const out = [];
  const walkDir = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkDir(full);
      else if (entry.name.endsWith('.js')) out.push(path.relative(repoRoot, full));
    }
  };
  walkDir(path.join(repoRoot, SRC_ROOT));
  return out.sort();
}

// 建立源文件的偏移索引。originalOffset 一律以文件开头为 0，UTF-16 码元计，与 Chrome 对齐。
export function buildIndex(contents) {
  const lineStarts = [0];
  for (let i = 0; i < contents.length; i += 1) if (contents[i] === '\n') lineStarts.push(i + 1);
  return { contents, lineStarts };
}

export function offsetToLine(index, offset) {
  let lo = 0;
  let hi = index.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (index.lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function lineToOffset(index, line) {
  return index.lineStarts[line - 1] ?? index.contents.length;
}

// 判断是否是「有代码的行」：用 acorn 词法分析，只有注释/空白的行不算代码。
export function codeLineMap(index) {
  const isCode = new Array(index.lineStarts.length).fill(false);
  try {
    const tokens = [...acorn.tokenizer(index.contents, { ecmaVersion: 'latest', sourceType: 'module' })];
    for (const tok of tokens) {
      const line = offsetToLine(index, tok.start);
      isCode[line - 1] = true;
    }
  } catch {
    // 词法失败时退化为「非空且非纯注释」的粗略判断。
    const lines = index.contents.split('\n');
    lines.forEach((text, i) => {
      const trimmed = text.trim();
      isCode[i] = trimmed !== '' && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
    });
  }
  return isCode;
}

// 抽取函数节点及其跨度，挂上最近的 BUOY 功能标记。
export function extractFunctions(index, tags) {
  const functions = [];
  let ast;
  try {
    ast = acorn.parse(index.contents, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch {
    return functions;
  }
  const visit = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression'
    ) {
      functions.push({
        name: inferName(node, parent),
        start: node.start,
        end: node.end,
        startLine: offsetToLine(index, node.start),
        endLine: offsetToLine(index, node.end),
        tag: tagForOffset(tags, node.start),
      });
    }
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      const value = node[key];
      if (Array.isArray(value)) for (const child of value) visit(child, node);
      else if (value && typeof value.type === 'string') visit(value, node);
    }
  };
  visit(ast, null);
  return functions.sort((a, b) => a.start - b.start);
}

function inferName(node, parent) {
  if (node.id?.name) return node.id.name;
  if (!parent) return '(anonymous)';
  if (parent.type === 'VariableDeclarator' && parent.id?.name) return parent.id.name;
  if (parent.type === 'Property' && parent.key) return parent.key.name ?? String(parent.key.value);
  if (parent.type === 'MethodDefinition' && parent.key) return parent.key.name;
  if (parent.type === 'CallExpression' || parent.type === 'NewExpression') return '(callback)';
  return '(anonymous)';
}

// 从源码注释里抓取形如 `// BUOY: some-tag` 的稳定功能标记。
export function extractTags(index) {
  const tags = [];
  const regex = /\/\/\s*BUOY:\s*([a-z0-9-]+)\s*(.*)$/gm;
  let match;
  while ((match = regex.exec(index.contents))) {
    const line = offsetToLine(index, match.index);
    tags.push({ tag: match[1], label: match[2].trim(), line, offset: match.index });
  }
  return tags;
}

export function tagForOffset(tags, offset) {
  let found = null;
  for (const t of tags) {
    if (t.offset <= offset) found = t.tag;
    else break;
  }
  return found ?? '(untagged)';
}
