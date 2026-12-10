/**
 * 离线压缩堆栈还原工具：
 * 读取浏览器捕获的压缩堆栈 + 内部离线保管的 source map，
 * 逐帧映射回原始 TS 文件 / 行 / 列 / 函数名，并可打印原始源码片段。
 *
 * 用法：
 *   npm run restore -- --sample                         # 还原校验脚本保存的样例堆栈
 *   tsx tools/restore-stack.ts --stack /path/stack.txt  # 还原指定堆栈文件
 *   tsx tools/restore-stack.ts --text "at ..." --map internal-maps/06-compliant/index-xxx.js.map
 *   ... --json                                          # 输出结构化 JSON
 *   ... --snippet                                       # 附带原始源码上下文
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceMapConsumer } from 'source-map-js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface ParsedFrame {
  raw: string;
  functionName?: string;
  isAsync: boolean;
  generatedFile: string;
  line: number;
  column: number;
}

export interface RestoredFrame extends ParsedFrame {
  originalSource?: string;
  originalFile?: string;
  originalLine?: number;
  originalColumn?: number;
  originalName?: string;
  mappingFound: boolean;
  snippet?: string;
}

/** 解析 V8/Chrome 风格堆栈帧 */
export function parseStack(stack: string): ParsedFrame[] {
  const frames: ParsedFrame[] = [];
  for (const rawLine of stack.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('at ')) continue;
    let body = line.slice(3).trim();
    let functionName: string | undefined;

    // 形如: at functionName (url:line:col)  或  at async functionName (url:line:col)
    const parenMatch = /^(?:async\s+)?(.+?)\s+\(([^()]*)\)\s*$/.exec(body);
    let location = body;
    let isAsync = /^async\s+/.test(body);
    if (parenMatch) {
      functionName = parenMatch[1].trim();
      isAsync = /^async\s+/.test(body);
      location = parenMatch[2].trim();
    } else {
      isAsync = /^async\s+/.test(body);
      body = body.replace(/^async\s+/, '');
      location = body;
    }

    // location 可能是 <anonymous> / native / URL:line:col
    const locMatch = /^(.*):(\d+):(\d+)$/.exec(location);
    if (!locMatch) continue;
    const generatedFile = locMatch[1].replace(/^file:\/\//, '');
    frames.push({
      raw: rawLine,
      functionName,
      isAsync,
      generatedFile,
      line: Number(locMatch[2]),
      // V8 堆栈列号为 1-based，source map 列为 0-based；还原时统一 -1（见 restoreFrame）
      column: Number(locMatch[3]),
    });
  }
  return frames;
}

/** 把 map 中的 sources 路径解析为仓库内相对路径（map 已从 dist/assets 移到 internal-maps） */
export function resolveOriginalSource(source: string | undefined, mapAbsPath: string): string | undefined {
  if (!source) return undefined;
  if (source.startsWith('file://')) return source.replace(/^file:\/\//, '');
  // 1) 相对 map 文件目录
  const nearMap = path.resolve(path.dirname(mapAbsPath), source);
  if (fs.existsSync(nearMap)) return path.relative(repoRoot, nearMap).split(path.sep).join('/');
  // 2) 去掉前导 ../ 后相对仓库根
  const stripped = source.replace(/^(?:\.\.\/)+/, '');
  const inRepo = path.join(repoRoot, stripped);
  if (fs.existsSync(inRepo)) return path.relative(repoRoot, inRepo).split(path.sep).join('/');
  // 3) 按 src/... 或 packages/... 后缀匹配
  const match = /((?:src|packages)\/.+)$/.exec(source);
  if (match) {
    const candidate = path.join(repoRoot, match[1]);
    if (fs.existsSync(candidate)) return match[1];
    return match[1]; // 即使文件不在当前检出（如仅靠 sourcesContent），也返回逻辑路径
  }
  return source;
}

export interface RestoreOptions {
  /** V8 列号到 source-map 0-based 列的偏移，默认 -1 */
  columnOffset?: number;
  snippet?: boolean;
  snippetRadius?: number;
}

export async function restoreStackWithMap(
  stack: string,
  mapPath: string,
  options: RestoreOptions = {},
): Promise<RestoredFrame[]> {
  const columnOffset = options.columnOffset ?? -1;
  const mapAbs = path.isAbsolute(mapPath) ? mapPath : path.join(repoRoot, mapPath);
  const rawMap = JSON.parse(fs.readFileSync(mapAbs, 'utf8')) as { file?: string };
  const consumer = new SourceMapConsumer(rawMap as never) as unknown as {
    originalPositionFor: (p: { line: number; column: number }) => { source?: string | null; line: number | null; column: number | null; name?: string | null };
    sourceContentFor: (source: string) => string | null;
  };

  const mapFileBase = rawMap.file ? path.basename(rawMap.file) : undefined;
  const frames = parseStack(stack);
  return frames.map((frame) => {
    const frameFileBase = path.basename(frame.generatedFile.split('?')[0]);
    const belongsToMap =
      frame.generatedFile !== '<anonymous>' &&
      frame.generatedFile !== 'eval' &&
      !frame.generatedFile.startsWith('node:') &&
      (mapFileBase ? frameFileBase === mapFileBase : true);

    if (!belongsToMap) {
      return { ...frame, mappingFound: false };
    }

    // 优先用校正后的列；若映射不到有效 source，再尝试原始列（兼容不同运行时约定）
    const candidates = [frame.column + columnOffset, frame.column, frame.column + 1];
    let mapped: ReturnType<NonNullable<typeof consumer>['originalPositionFor']> | undefined;
    for (const col of candidates) {
      const candidate = consumer.originalPositionFor({ line: frame.line, column: Math.max(0, col) });
      if (candidate.source && candidate.line != null) {
        mapped = candidate;
        break;
      }
    }
    const originalFile = resolveOriginalSource(mapped?.source ?? undefined, mapAbs);
    const restored: RestoredFrame = {
      ...frame,
      originalSource: mapped?.source ?? undefined,
      originalFile,
      originalLine: mapped?.line ?? undefined,
      originalColumn: mapped?.column ?? undefined,
      originalName: mapped?.name ?? undefined,
      mappingFound: Boolean(mapped?.source && mapped?.line != null),
    };

    if (options.snippet && restored.originalFile && restored.originalLine) {
      const sourceAbs = path.join(repoRoot, restored.originalFile);
      let content: string | null = null;
      try {
        content = consumer.sourceContentFor(mapped!.source!);
      } catch {
        content = null;
      }
      if (!content && fs.existsSync(sourceAbs)) content = fs.readFileSync(sourceAbs, 'utf8');
      if (content) {
        const lines = content.split(/\r?\n/);
        const radius = options.snippetRadius ?? 3;
        const center = restored.originalLine;
        const start = Math.max(1, center - radius);
        const end = Math.min(lines.length, center + radius);
        restored.snippet = lines
          .slice(start - 1, end)
          .map((text, i) => `${String(start + i).padStart(4)} ${start + i === center ? '→ ' : '  '}${text}`)
          .join('\n');
      }
    }
    return restored;
  });
}

export function formatRestoredStack(messageLine: string, frames: RestoredFrame[]): string {
  const out: string[] = [];
  if (messageLine) out.push(messageLine);
  for (const f of frames) {
    const asyncPrefix = f.isAsync ? 'async ' : '';
    if (f.mappingFound && f.originalFile && f.originalLine != null) {
      const name = f.originalName || f.functionName || '<anonymous>';
      out.push(
        `    at ${asyncPrefix}${name}  →  ${f.originalFile}:${f.originalLine}:${f.originalColumn ?? '?'}`,
      );
      out.push(
        `         压缩位置 ${path.basename(f.generatedFile)}:${f.line}:${f.column}  (原始列 0-based=${f.originalColumn})`,
      );
      if (f.snippet) out.push(f.snippet.split('\n').map((l) => `         ${l}`).join('\n'));
    } else {
      out.push(`    at ${asyncPrefix}${f.functionName ?? '<unknown>'} (${f.generatedFile}:${f.line}:${f.column})  [未映射]`);
    }
  }
  return out.join('\n');
}

/** 找到合规版内部映射目录中与某 JS 产物对应的 map（默认取 manifest 第一个） */
export function resolveCompliantMap(mapArg?: string): string {
  if (mapArg) return path.isAbsolute(mapArg) ? mapArg : path.join(repoRoot, mapArg);
  const manifestPath = path.join(repoRoot, 'internal-maps/06-compliant/manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { maps?: Array<{ mapFile: string }> };
    const first = manifest.maps?.[0]?.mapFile;
    if (first) return path.join(repoRoot, 'internal-maps/06-compliant', first);
  }
  const dir = path.join(repoRoot, 'internal-maps/06-compliant');
  const map = fs.readdirSync(dir).find((f) => f.endsWith('.map'));
  if (map) return path.join(dir, map);
  throw new Error('未找到合规版内部映射，请先运行 npm run build:all（含映射隔离）');
}

function readStackInput(args: string[]): { stack: string; messageLine: string } {
  const stackIdx = args.indexOf('--stack');
  const textIdx = args.indexOf('--text');
  if (stackIdx >= 0) {
    const file = args[stackIdx + 1];
    const abs = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
    const raw = fs.readFileSync(abs, 'utf8');
    const firstLine = raw.split(/\r?\n/)[0] ?? '';
    return { stack: raw, messageLine: firstLine.includes(':') ? firstLine : '' };
  }
  if (textIdx >= 0) {
    const text = args[textIdx + 1];
    return { stack: text, messageLine: text.split(/\r?\n/)[0] ?? '' };
  }
  if (args.includes('--sample')) {
    const sample = path.join(repoRoot, 'internal-maps/06-compliant/sample-captured-stack.txt');
    if (!fs.existsSync(sample)) throw new Error(`样例堆栈不存在: ${sample}，请先运行 npm run verify:stack 生成`);
    const raw = fs.readFileSync(sample, 'utf8');
    return { stack: raw, messageLine: raw.split(/\r?\n/)[0] ?? '' };
  }
  throw new Error('请通过 --stack <文件>、--text "<堆栈>" 或 --sample 提供压缩堆栈');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const withSnippet = args.includes('--snippet');
  const mapPath = resolveCompliantMap(args.indexOf('--map') >= 0 ? args[args.indexOf('--map') + 1] : undefined);
  const { stack, messageLine } = readStackInput(args);
  const frames = await restoreStackWithMap(stack, mapPath, { snippet: withSnippet });

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ map: path.relative(repoRoot, mapPath), messageLine, frames }, null, 2)}\n`);
    return;
  }
  // eslint-disable-next-line no-console
  console.log(formatRestoredStack(messageLine, frames));
  const unmapped = frames.filter((f) => !f.mappingFound);
  if (unmapped.length > 0) {
    // eslint-disable-next-line no-console
    console.error(`\n⚠ ${unmapped.length} 个帧未能映射（可能是浏览器内部帧或映射不匹配）`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[restore-stack] 失败:', err.message);
    process.exit(1);
  });
}
