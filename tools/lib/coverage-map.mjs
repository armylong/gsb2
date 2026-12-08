import fs from 'node:fs';
import path from 'node:path';
import { TraceMap, eachMapping, allGeneratedPositionsFor } from '@jridgewell/trace-mapping';

// 产物 chunk → 原始源的映射。
// 关键点：Vite 8/rolldown 的 chunk.modules 元信息为空，因此模块归属一律以 .map 的 sources 为准。
// 生成的每一行按其起始列查源；查不到的行归入「构建注入」（运行时/预载 polyfill 等）。

export function loadVariantArtifacts(distDir, repoRoot) {
  const manifestPath = path.join(distDir, 'build-manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`缺少构建清单：${manifestPath}（请先 npm run build）`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const chunks = manifest.chunks.map((chunk) => {
    const filePath = path.join(distDir, chunk.fileName);
    const code = fs.readFileSync(filePath, 'utf8');
    const map = JSON.parse(fs.readFileSync(`${filePath}.map`, 'utf8'));
    return buildChunkModel({ chunk, code, map, distDir, repoRoot });
  });
  return { manifest, chunks };
}

function buildChunkModel({ chunk, code, map, distDir, repoRoot }) {
  const traceMap = new TraceMap(map);
  const lineStarts = [0];
  for (let i = 0; i < code.length; i += 1) if (code[i] === '\n') lineStarts.push(i + 1);
  const lineStart = (line) => lineStarts[line - 1] ?? code.length;
  const totalLines = lineStarts.length;

  const sources = map.sources.map((source) => {
    const absolute = path.resolve(distDir, chunk.fileName, '..', source);
    return path.relative(repoRoot, absolute).split(path.sep).join('/');
  });

  // 逐生成行记录归属：同一生成行可能承载多个原始行（打包器会把短语句合并到一行），
  // 所以这里是「一行多归属」，而不是只取最左侧那一个。
  const ownersByLine = new Array(totalLines).fill(null);
  eachMapping(traceMap, (m) => {
    if (m.source == null || m.originalLine == null) return;
    const sourceIdx = map.sources.indexOf(m.source);
    if (sourceIdx < 0 || m.generatedLine > totalLines) return;
    const list = (ownersByLine[m.generatedLine - 1] ??= []);
    const key = `${sourceIdx}#${m.originalLine}`;
    if (!list.some((o) => o.key === key)) {
      list.push({
        key,
        source: sources[sourceIdx],
        sourceIdx,
        originalLine: m.originalLine,
        generatedColumn: m.generatedColumn,
      });
    }
  });
  // 排序后，行首归属（generatedColumn 最小）用于「加载量」统计，避免重复计数。
  for (let i = 0; i < totalLines; i += 1) {
    const list = ownersByLine[i];
    if (list) list.sort((a, b) => a.generatedColumn - b.generatedColumn);
  }
  const lineOwner = ownersByLine.map((list) => (list && list.length ? list[0] : null));

  // 反向索引：原始行 → 承载它的生成行（用于把生成行覆盖折算回原始行覆盖）。
  const generatedLinesByOriginal = new Map();
  ownersByLine.forEach((list, i) => {
    if (!list) return;
    for (const owner of list) {
      const entry = generatedLinesByOriginal.get(owner.key) ?? [];
      if (!entry.includes(i + 1)) entry.push(i + 1);
      generatedLinesByOriginal.set(owner.key, entry);
    }
  });

  function generatedLineOfOffset(offset) {
    let lo = 0;
    let hi = totalLines - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  // 生成偏移 → 原始源位置（用于报告里定位具体代码点，非覆盖统计）。
  function toOriginal(offset) {
    const line = generatedLineOfOffset(offset);
    const column = offset - lineStart(line);
    let best = null;
    eachMapping(traceMap, (m) => {
      if (m.generatedLine !== line || m.source == null) return;
      if (m.generatedColumn <= column) best = m;
    });
    if (!best) return null;
    return {
      source: sources[map.sources.indexOf(best.source)],
      originalLine: best.originalLine,
      originalColumn: best.originalColumn ?? 0,
      generatedLine: line,
    };
  }

  return {
    fileName: chunk.fileName,
    isEntry: chunk.isEntry,
    isDynamicEntry: chunk.isDynamicEntry,
    imports: chunk.imports ?? [],
    dynamicImports: chunk.dynamicImports ?? [],
    sizeBytes: chunk.sizeBytes,
    code,
    lineStarts,
    totalLines,
    lineOwner,
    ownersByLine,
    sources: [...new Set(sources)],
    toOriginal,
    generatedLineOfOffset,
    isInjectedLine(generatedLine) {
      return lineOwner[generatedLine - 1] == null;
    },
    // 该 chunk 中有原始映射的生成行数，按源文件统计。用于「加载量」。
    mappedLinesBySource() {
      const counts = new Map();
      for (const owner of lineOwner) {
        if (!owner) continue;
        counts.set(owner.source, (counts.get(owner.source) ?? 0) + 1);
      }
      return counts;
    },
    // 该 chunk 携带的「不同原始行」数，按源文件统计。比生成行数更贴近业务代码量。
    originalLinesBySource() {
      const counts = new Map();
      for (const [key] of generatedLinesByOriginal) {
        const [, ...rest] = key.split('#');
        const source = sources[Number(key.split('#')[0])];
        counts.set(source, (counts.get(source) ?? 0) + 1);
      }
      return counts;
    },
    generatedLinesForOriginal(source, originalLine) {
      return generatedLinesByOriginal.get(`${source}#${originalLine}`) ?? [];
    },
    // 原始位置 → 生成位置（按 source 名 + 原始行列）。用于语句级探针。
    generatedPositionForOriginal(source, originalLine, originalColumn = 0) {
      const sourceIdx = sources.indexOf(source);
      if (sourceIdx < 0) return null;
      const positions = allGeneratedPositionsFor(traceMap, {
        source: map.sources[sourceIdx],
        line: originalLine,
        column: originalColumn,
      });
      if (!positions.length) return null;
      // 同一原始位置可能被复制到多处，取第一处即可作探针。
      return { line: positions[0].line, column: positions[0].column };
    },
    primarySource: null,
  };
}

// 把一次 CDP takePreciseCoverage 的结果换算成「原始源上哪些行执行过」。
//
// 关键：CDP 每个函数带一组 ranges，ranges[0] 是函数整体，其后的子区间是块。
// 顶层模块函数的 ranges[0] 恒为 count=1 且覆盖整个文件；若直接拿它做判断，
// 整份文件都会被算成「已执行」。正确做法是「最内层区间优先」：
// 某一行是否执行，取决于覆盖它的最小那个区间的 count。
export function mapTakeToOriginal(take, chunksByUrl) {
  const executedLinesBySource = new Map(); // source -> Set<originalLine>
  const perChunk = new Map(); // fileName -> { functions, executedFunctions }
  for (const script of take.result) {
    const chunk = chunksByUrl.get(script.url);
    if (!chunk) continue;
    const hitGeneratedLines = new Set();
    let functions = 0;
    let executedFunctions = 0;

    // 收集所有区间（生成偏移），跨函数比较，取包含该偏移的最小跨度区间。
    const intervals = [];
    for (const fn of script.functions) {
      functions += 1;
      if (fn.ranges[0]?.count > 0) executedFunctions += 1;
      for (const range of fn.ranges) {
        intervals.push({ start: range.startOffset, end: range.endOffset, count: range.count });
      }
    }
    intervals.sort((a, b) => a.start - b.start || b.end - a.end);

    // 每个生成行的「起始偏移」用它所在最内层区间的 count 判定。
    for (let line = 1; line <= chunk.totalLines; line += 1) {
      const offset = chunk.lineStarts[line - 1];
      let best = null;
      for (const iv of intervals) {
        if (iv.start > offset) break; // 区间按 start 升序，后续不可能再包含
        if (offset < iv.end && (!best || iv.end - iv.start < best.end - best.start)) best = iv;
      }
      if (best && best.count > 0) hitGeneratedLines.add(line);
    }

    for (const line of hitGeneratedLines) {
      const owners = chunk.ownersByLine[line - 1];
      if (!owners) continue; // 构建注入行，不计入业务源码覆盖
      for (const owner of owners) {
        const set = executedLinesBySource.get(owner.source) ?? new Set();
        set.add(owner.originalLine);
        executedLinesBySource.set(owner.source, set);
      }
    }
    perChunk.set(chunk.fileName, { functions, executedFunctions });
  }
  return { executedLinesBySource, perChunk };
}

// 判定一个原始源文件的「字符区间」是否被执行（更细于整行）。
// 用于把「函数未命中」与「分支未命中」落实到具体语句。
// 做法：对区间内每个里程碑偏移，取其生成行与列，再按最内层 CDP 区间判定 count。
export function executedOffsetsForChunk(script, chunk, probes) {
  const intervals = [];
  for (const fn of script.functions) {
    for (const range of fn.ranges) {
      intervals.push({ start: range.startOffset, end: range.endOffset, count: range.count });
    }
  }
  intervals.sort((a, b) => a.start - b.start || b.end - a.end);
  const hit = [];
  for (const probe of probes) {
    if (probe.source !== chunk.sourceInChunk) continue;
    const gen = chunk.generatedPositionForOriginal(probe.source, probe.line, probe.column ?? 0);
    if (!gen) continue;
    const offset = chunk.lineStarts[gen.line - 1] + gen.column;
    let best = null;
    for (const iv of intervals) {
      if (iv.start > offset) break;
      if (offset >= iv.start && offset < iv.end && (!best || iv.end - iv.start < best.end - best.start)) best = iv;
    }
    hit.push({ ...probe, count: best ? best.count : 0 });
  }
  return hit;
}
