import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVariantArtifacts, mapTakeToOriginal, executedOffsetsForChunk } from './lib/coverage-map.mjs';
import * as acorn from 'acorn';
import {
  listOriginalFiles,
  buildIndex,
  codeLineMap,
  extractTags,
  extractFunctions,
} from './lib/source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportsDir = path.join(root, 'reports');

// ---------------------------------------------------------------------------
// 1. 原始源模型（与版本无关）
// ---------------------------------------------------------------------------
const files = listOriginalFiles(root);
const sources = new Map();
for (const rel of files) {
  const contents = fs.readFileSync(path.join(root, rel), 'utf8');
  const index = buildIndex(contents);
  const tags = extractTags(index);
  const functions = extractFunctions(index, tags);
  const isCode = codeLineMap(index);
  const totalLines = index.lineStarts.length;
  const codeLines = isCode.reduce((n, v) => n + (v ? 1 : 0), 0);
  sources.set(rel, { rel, contents, index, tags, functions, isCode, totalLines, codeLines });
}

// 每个源文件的「功能」，按 BUOY 标记切段；未打标记的行归入文件级 fallback。
function tagRanges(source) {
  const ranges = [];
  const lines = source.index.lineStarts.length;
  const sorted = [...source.tags].sort((a, b) => a.line - b.line);
  for (let i = 0; i < sorted.length; i += 1) {
    const start = sorted[i].line;
    const end = i + 1 < sorted.length ? sorted[i + 1].line - 1 : lines;
    ranges.push({ tag: sorted[i].tag, label: sorted[i].label, startLine: start, endLine: end });
  }
  if (ranges.length === 0) ranges.push({ tag: '(untagged)', label: '', startLine: 1, endLine: lines });
  return ranges;
}

// ---------------------------------------------------------------------------
// 2. 读两版产物 + 原始覆盖数据
// ---------------------------------------------------------------------------
const variants = {};
for (const variant of ['ref', 'split']) {
  const distDir = path.join(root, 'dist', variant);
  if (!fs.existsSync(distDir)) throw new Error(`缺少 ${variant} 产物，请先 npm run build`);
  const artifacts = loadVariantArtifacts(distDir, root);
  const chunksByPath = new Map(artifacts.chunks.map((c) => [c.fileName, c]));
  variants[variant] = { artifacts, chunksByPath };
}

const raw = JSON.parse(fs.readFileSync(path.join(reportsDir, 'raw.json'), 'utf8'));

// 汇总：每版每场景每段，每个原始源文件的已执行行集合。
const coverage = {};
for (const run of raw.runs) {
  const variant = variants[run.variant];
  const byPhase = {};
  let cumulative = new Map(); // source -> Set<line>
  const phases = [];
  for (const { phase, scripts } of run.takes) {
    const take = { result: scripts.map((s) => ({ ...s.script, url: s.key })) };
    const mapped = mapTakeToOriginal(take, variant.chunksByPath);
    const phaseSet = new Map();
    for (const [source, lineSet] of mapped.executedLinesBySource) {
      phaseSet.set(source, new Set(lineSet));
      const cum = cumulative.get(source) ?? new Set();
      for (const line of lineSet) cum.add(line);
      cumulative.set(source, cum);
    }
    phases.push({ phase, executed: phaseSet, chunks: mapped.perChunk, scripts: take.result });
    byPhase[phase] = { executed: phaseSet };
  }
  // 记录每段之后的累计（用于「冷开后」「填一条后」等增量表述）。
  const cumulativeByPhase = {};
  let acc = new Map();
  for (const { phase, executed } of phases) {
    for (const [source, lineSet] of executed) {
      const set = acc.get(source) ?? new Set();
      for (const line of lineSet) set.add(line);
      acc.set(source, set);
    }
    cumulativeByPhase[phase] = new Map(
      [...acc.entries()].map(([source, set]) => [source, new Set(set)]),
    );
  }
  coverage[`${run.scenario}/${run.variant}`] = { run, phases, cumulativeByPhase };
}

// ---------------------------------------------------------------------------
// 3. 计算每个功能的指标
// ---------------------------------------------------------------------------
function coveredIn(setMap, source, line) {
  return setMap.get(source)?.has(line) ?? false;
}

function featureMetrics(scenario, variant, phaseSets) {
  const out = [];
  for (const [rel, source] of sources) {
    for (const range of tagRanges(source)) {
      const codeLinesInRange = [];
      for (let line = range.startLine; line <= range.endLine; line += 1) {
        if (source.isCode[line - 1]) codeLinesInRange.push(line);
      }
      const covered = codeLinesInRange.filter((line) => {
        // 该行在任一分段（phaseSets）中被执行过
        return phaseSets.some((setMap) => coveredIn(setMap, rel, line));
      });
      out.push({
        file: rel,
        tag: range.tag,
        label: range.label,
        startLine: range.startLine,
        endLine: range.endLine,
        codeLines: codeLinesInRange.length,
        coveredLines: covered.length,
        ratio: codeLinesInRange.length === 0 ? null : covered.length / codeLinesInRange.length,
      });
    }
  }
  return out;
}

// 用「冷开 + 填一条」两段的覆盖作为主路径覆盖（与普通录入路径一致）。
function primaryPhaseSets(scenarioKey) {
  const entry = coverage[`${scenarioKey}`];
  if (!entry) return [];
  return entry.phases
    .filter((p) => ['cold', 'record'].includes(p.phase))
    .map((p) => p.executed);
}

function importPhaseSet() {
  const entry = coverage['normal/split'];
  const phase = entry.phases.find((p) => p.phase === 'import');
  return phase ? [phase.executed] : [];
}

// 直接进入二级页场景覆盖。
function secondaryPhaseSet(variant) {
  const entry = coverage[`direct-secondary/${variant}`];
  const phase = entry.phases.find((p) => p.phase === 'secondary');
  return phase ? [phase.executed] : [];
}

const featurePrimary = {
  ref: featureMetrics('normal', 'ref', primaryPhaseSets('normal/ref')),
  split: featureMetrics('normal', 'split', primaryPhaseSets('normal/split')),
};
const featureSecondary = {
  ref: featureMetrics('direct-secondary', 'ref', secondaryPhaseSet('ref')),
  split: featureMetrics('direct-secondary', 'split', secondaryPhaseSet('split')),
};

// 每版每功能在「冷开 / 填一条 / 打开导入」三段后的累计覆盖率。
const phaseNames = ['cold', 'record', 'import'];
const perPhase = {};
for (const variant of ['ref', 'split']) {
  perPhase[variant] = {};
  for (const phase of phaseNames) {
    const entry = coverage[`normal/${variant}`];
    const cumulative = entry.cumulativeByPhase[phase];
    perPhase[variant][phase] = featureMetrics('normal', variant, [cumulative]);
  }
}

// ---------------------------------------------------------------------------
// 4. 加载量：每段新增的脚本与原始行数
// ---------------------------------------------------------------------------
function loadMetrics(variant) {
  const { artifacts } = variants[variant];
  const byChunk = new Map(artifacts.chunks.map((c) => [c.fileName, c]));
  const perPhaseLoad = {};
  for (const run of raw.runs.filter((r) => r.variant === variant && r.scenario === 'normal')) {
    for (const load of run.loaded) {
      const chunk = byChunk.get(load.path);
      if (!chunk) continue;
      const entry = (perPhaseLoad[load.phase] ??= { chunks: [], bytes: 0, originalLines: 0 });
      if (entry.chunks.some((c) => c.fileName === chunk.fileName)) continue;
      entry.chunks.push({
        fileName: chunk.fileName,
        bytes: chunk.sizeBytes,
        sources: chunk.sources,
        injectedLines: [...chunk.lineOwner].filter((o) => o == null).length,
        originalLines: mappedOriginalLineCount(chunk),
      });
      entry.bytes += chunk.sizeBytes;
      entry.originalLines += mappedOriginalLineCount(chunk);
    }
  }
  return perPhaseLoad;
}

// chunk 的「原始业务行数」= 所有 sources 中被映射到的不同原始行之和。
function mappedOriginalLineCount(chunk) {
  let total = 0;
  for (const [, count] of chunk.originalLinesBySource()) total += count;
  return total;
}
for (const variant of ['ref', 'split']) {
  for (const chunk of variants[variant].artifacts.chunks) {
    chunk.originalLineCount = mappedOriginalLineCount(chunk);
  }
}
const loads = { ref: loadMetrics('ref'), split: loadMetrics('split') };

// ---------------------------------------------------------------------------
// 5. 分类：实现中已没走到 vs 应延后到第二入口
// ---------------------------------------------------------------------------
// 规则：
//   - 主路径（冷开+填一条）覆盖率为 0，且直接进入二级页能覆盖 → 延后到第二入口；
//   - 主路径覆盖率为 0，直接进入二级页也为 0 → 实现中已没走到（含死代码）；
//   - 主路径部分覆盖（有分支没走到）→ 分别标注「分支未覆盖」。
function classify(variant) {
  const primary = featurePrimary[variant];
  const secondary = featureSecondary[variant];
  const secondaryMap = new Map(secondary.map((f) => [`${f.file}|${f.tag}`, f]));
  const out = [];
  for (const f of primary) {
    const key = `${f.file}|${f.tag}`;
    const sec = secondaryMap.get(key);
    let category;
    if (f.ratio === 0) {
      if (sec && sec.ratio > 0) category = 'deferred';
      else if (sec && sec.ratio === 0) category = 'dead';
      else category = 'dead';
    } else if (f.ratio === 1) {
      category = 'covered';
    } else {
      category = 'partial';
    }
    out.push({
      ...f,
      secondaryRatio: sec?.ratio ?? null,
      category,
    });
  }
  return out;
}
const classification = { ref: classify('ref'), split: classify('split') };

// -----------------------------------------------------------------------------------------------------------------------------------------------
// 6. 产品回查：每个功能在两版中的产物文件
// -----------------------------------------------------------------------------------------------------------------------------------------------
function artifactOwners(variant) {
  const { artifacts } = variants[variant];
  const out = new Map(); // source -> [{fileName,isEntry,isDynamicEntry,bytes}]
  for (const chunk of artifacts.chunks) {
    const sourcesInChunk = chunk.mappedLinesBySource();
    for (const [source] of sourcesInChunk) {
      const list = out.get(source) ?? [];
      list.push({
        fileName: chunk.fileName,
        isEntry: chunk.isEntry,
        isDynamicEntry: chunk.isDynamicEntry,
        bytes: chunk.sizeBytes,
      });
      out.set(source, list);
    }
  }
  return out;
}
const owners = { ref: artifactOwners('ref'), split: artifactOwners('split') };

// -----------------------------------------------------------------------------------------------------------------------------------------------
// 7. 一致性断言：普通录入在两版中行为一致
// -----------------------------------------------------------------------------------------------------------------------------------------------
function normalizeRecordState(state) {
  if (!state) return null;
  const saved = state.saved?.map(({ savedAt, ...rest }) => rest) ?? [];
  return { draft: state.draft, problems: state.problems, saved, status: state.status, hint: state.hint };
}
const recordStates = {};
for (const run of raw.runs.filter((r) => r.scenario === 'normal')) {
  const rec = run.states.find((s) => s.phase === 'record');
  recordStates[run.variant] = normalizeRecordState(rec?.state);
}
const behaviorMatch = JSON.stringify(recordStates.ref) === JSON.stringify(recordStates.split);

// -----------------------------------------------------------------------------------------------------------------------------------------------
// 8. 输出 JSON + Markdown
// -----------------------------------------------------------------------------------------------------------------------------------------------
// -----------------------------------------------------------------------------------------------------------------------------------------------
// 8. 语句级深查：把「函数未命中 / 分支未命中」落实到语句
// -----------------------------------------------------------------------------------------------------------------------------------------------
// 行级覆盖会把「打包器合并到同一生成行的多个原始行」暴露成部分覆盖；
// 这里直接用 CDP 的块区间按原始字符位置判定，能区分「整个函数体没跑」与「某条分支没跑」。

// 取每个函数体内可探测的字符位置：函数体起点、每个语句起点、每个 if/return 的语句起点。
function statementProbes(source, fnNode) {
  const probes = [];
  const add = (node, kind) => {
    if (!node) return;
    probes.push({ line: offsetToLinePublic(source.index, node.start), column: columnOf(source.index, node.start), kind, snippet: snippetAt(source, node.start) });
  };
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.start >= fnNode.start && node.end <= fnNode.end) {
      if (/Statement$/.test(node.type) || node.type === 'VariableDeclaration') add(node, node.type);
      if (node.type === 'IfStatement') {
        add(node.consequent, 'if-then');
        if (node.alternate) add(node.alternate, 'if-else');
      }
      if (node.type === 'ReturnStatement') add(node, 'return');
      if (node.type === 'ThrowStatement') add(node, 'throw');
    }
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      const value = node[key];
      if (Array.isArray(value)) for (const child of value) visit(child);
      else if (value && typeof value.type === 'string') visit(value);
    }
  };
  visit(fnNode);
  return probes;
}

function columnOf(index, offset) {
  const line = offsetToLinePublic(index, offset);
  return offset - index.lineStarts[line - 1];
}

function snippetAt(source, offset) {
  return source.contents.slice(offset, offset + 60).split('\n')[0].trim();
}

function offsetToLinePublic(index, offset) {
  let lo = 0;
  let hi = index.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (index.lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

// 找到与某个 (file, tag) 对应的 AST 函数节点。
function functionNodeFor(source, feature) {
  let ast;
  try {
    ast = acorn.parse(source.contents, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch {
    return null;
  }
  let found = null;
  const visit = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    if (!found && node.start >= lineOffset(source, feature.startLine) && node.start <= lineOffset(source, feature.endLine)) {
      const isFn = node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression';
      if (isFn) found = node;
    }
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      const value = node[key];
      if (Array.isArray(value)) for (const child of value) visit(child, node);
      else if (value && typeof value.type === 'string') visit(value, node);
    }
  };
  visit(ast, null);
  return found;
}

function lineOffset(source, line) {
  return source.index.lineStarts[line - 1] ?? source.contents.length;
}

// 用哪一版的产物、哪一段的 CDP 原始数据做深查。
// 选 split，因为它的 chunk 边界与源码模块一一对应，映射最干净。
function deepDive(variant, scenario) {
  const entry = coverage[`${scenario}/${variant}`];
  const { artifacts, chunksByPath } = variants[variant];
  const phasePhases = entry.phases.filter((p) => (scenario === 'normal' ? ['cold', 'record'].includes(p.phase) : true));
  const sourcesToCheck = [...sources.values()];
  const out = [];
  for (const source of sourcesToCheck) {
    const featureList = classification[variant].filter((f) => f.file === source.rel && f.category !== 'covered');
    if (featureList.length === 0) continue;
    const chunk = artifacts.chunks.find((c) => c.sources.includes(source.rel) && c.sources.length === 1)
      ?? artifacts.chunks.find((c) => c.sources.includes(source.rel));
    if (!chunk) continue;
    const chunkWithAlias = { ...chunk, sourceInChunk: source.rel };
    for (const feature of featureList) {
      const node = functionNodeFor(source, feature);
      if (!node) continue;
      const probes = statementProbes(source, node).map((p) => ({ ...p, source: source.rel }));
      // 逐个 phase 取 CDP 原始区间，合并（任一段命中即视为命中）。
      const counts = new Map();
      for (const phase of phasePhases) {
        for (const script of phase.scripts ?? []) {
          // 区间偏移是相对该脚本自身的，必须与 chunk 文件一一对应，不能混用别的脚本。
          if (!script.functions || script.url !== chunk.fileName) continue;
          const hits = executedOffsetsForChunk(script, chunkWithAlias, probes);
          for (const h of hits) {
            const key = `${h.line}:${h.column}`;
            counts.set(key, Math.max(counts.get(key) ?? 0, h.count));
          }
        }
      }
      const bodyProbes = probes.filter((p) => !['if-then', 'if-else'].includes(p.kind));
      const bodyHit = bodyProbes.filter((p) => counts.get(`${p.line}:${p.column}`) > 0);
      const branchProbes = probes.filter((p) => p.kind.startsWith('if'));
      out.push({
        file: feature.file,
        tag: feature.tag,
        category: feature.category,
        lineRatio: feature.ratio,
        functionBodyExecuted: bodyHit.length > 0,
        statements: bodyProbes.length,
        statementsExecuted: bodyHit.length,
        branches: branchProbes.map((p) => ({ arm: p.kind, line: p.line, snippet: p.snippet, executed: (counts.get(`${p.line}:${p.column}`) ?? 0) > 0 })),
      });
    }
  }
  return out;
}

const deepDivePrimary = { ref: deepDive('ref', 'normal'), split: deepDive('split', 'normal') };
const deepDiveSecondary = { ref: deepDive('ref', 'direct-secondary'), split: deepDive('split', 'direct-secondary') };

const summary = {
  generatedAt: new Date().toISOString(),
  chromeVersion: raw.runs[0]?.chromeVersion,
  variants: ['ref', 'split'],
  scenarios: [
    { id: 'normal', title: '普通录入路径：冷开 → 填一条 → 打开导入并检查' },
    { id: 'direct-secondary', title: '直接进入二级页（验证延后代码依然有用）' },
  ],
  loads,
  perPhase: summarizePerPhase(perPhase),
  classification: {
    ref: classification.ref.filter((f) => f.ratio !== 1).concat(classification.ref.filter((f) => f.ratio === 1)),
    split: classification.split.filter((f) => f.ratio !== 1).concat(classification.split.filter((f) => f.ratio === 1)),
  },
  behaviorMatch,
  recordStates,
  pageErrors: raw.runs.flatMap((r) => r.errors.map((e) => ({ scenario: r.scenario, variant: r.variant, ...e }))),
  deepDive: { primary: deepDivePrimary, secondary: deepDiveSecondary },
  artifacts: {
    ref: artifactsForVariant('ref'),
    split: artifactsForVariant('split'),
  },
};

function summarizePerPhase(pp) {
  const out = {};
  for (const variant of Object.keys(pp)) {
    out[variant] = {};
    for (const phase of Object.keys(pp[variant])) {
      const feats = pp[variant][phase];
      const codeTotal = feats.reduce((n, f) => n + f.codeLines, 0);
      const covered = feats.reduce((n, f) => n + f.coveredLines, 0);
      out[variant][phase] = {
        featureCoverage: codeTotal ? covered / codeTotal : null,
        coveredLines: covered,
        codeLines: codeTotal,
        featuresFullyCovered: feats.filter((f) => f.ratio === 1).length,
        featuresTouched: feats.filter((f) => f.ratio > 0).length,
        featuresTotal: feats.filter((f) => f.codeLines > 0).length,
      };
    }
  }
  return out;
}

function artifactsForVariant(variant) {
  return variants[variant].artifacts.chunks.map((c) => ({
    fileName: c.fileName,
    isEntry: c.isEntry,
    isDynamicEntry: c.isDynamicEntry,
    bytes: c.sizeBytes,
    sources: c.sources,
    originalLines: mappedOriginalLineCount(c),
    injectedLines: [...c.lineOwner].filter((o) => o == null).length,
  }));
}

fs.writeFileSync(path.join(reportsDir, 'summary.json'), JSON.stringify(summary, null, 2));

// Markdown：给人看的报告。
writeMarkdown(summary);
console.log('已生成 reports/summary.json 与 reports/coverage-report.md');

// -----------------------------------------------------------------------------------------------------------------------------------------------
function featureTable(variant) {
  const rows = [];
  const sorted = [...classification[variant]].sort((a, b) => {
    const order = { dead: 0, deferred: 1, partial: 2, covered: 3 };
    return (order[a.category] - order[b.category]) || (a.file.localeCompare(b.file)) || (a.startLine - b.startLine);
  });
  for (const f of sorted) {
    const cat =
      f.category === 'dead' ? '实现中已没走到'
        : f.category === 'deferred' ? '应延后到第二入口'
        : f.category === 'partial' ? '分支未覆盖'
        : '主路径已覆盖';
    const own = owners[variant].get(f.file) ?? [];
    rows.push(
      `| \`${f.file}:${f.startLine}-${f.endLine}\` | \`${f.tag}\` | ${(f.ratio * 100).toFixed(0)}% | ${f.secondaryRatio == null ? '—' : (f.secondaryRatio * 100).toFixed(0) + '%'} | ${cat} | ${own.map((o) => o.fileName).join('<br>')} |`,
    );
  }
  return rows.join('\n');
}

function loadTable(variant) {
  const l = loads[variant] ?? {};
  const rows = [];
  for (const phase of ['cold', 'record', 'import']) {
    const e = l[phase];
    if (!e) continue;
    rows.push(
      `| ${phase} | ${e.chunks.map((c) => `\`${c.fileName}\``).join('<br>')} | ${e.bytes} | ${e.chunks.reduce((n, c) => n + c.originalLines, 0)} |`,
    );
  }
  return rows.join('\n');
}

function writeMarkdown(summary) {
  const md = [];
  md.push('# 浮标录入样例：生产包代码覆盖率对照报告');
  md.push('');
  md.push(`- 生成时间：${summary.generatedAt}`);
  md.push(`- 驱动：真实 Chrome \`${summary.chromeVersion}\`（puppeteer-core + CDP Precise Coverage）`);
  md.push(`- 对照版本：\`ref\`（参考版，二级页静态内联） / \`split\`（拆分版，二级页动态 import）`);
  md.push('');
  md.push('## 1. 每段加载量与执行覆盖的变化');
  md.push('');
  md.push('### 加载量（按段新增的产物文件）');
  for (const variant of ['ref', 'split']) {
    md.push('');
    md.push(`**${variant}**`);
    md.push('');
    md.push('| 段 | 新增产物 | 字节 | 对应原始业务行 |');
    md.push('|---|---|---|---|');
    md.push(loadTable(variant));
  }
  md.push('');
  md.push('### 执行覆盖（功能级，按段累计）');
  md.push('');
  md.push('| 版本 | 段 | 已执行原始行 | 功能覆盖 | 已触及功能 |');
  md.push('|---|---|---|---|---|');
  for (const variant of ['ref', 'split']) {
    for (const phase of ['cold', 'record', 'import']) {
      const s = summary.perPhase[variant][phase];
      if (!s) continue;
      md.push(
        `| ${variant} | ${phase} | ${s.coveredLines}/${s.codeLines} | ${(s.featureCoverage * 100).toFixed(0)}% | ${s.featuresTouched}/${s.featuresTotal} |`,
      );
    }
  }
  md.push('');
  md.push('## 2. 普通录入行为一致性');
  md.push('');
  md.push(`两版「填一条记录」后的表单状态：**${summary.behaviorMatch ? '一致' : '不一致'}**（逐字段值、问题码、保存结果、提示文本）。`);
  md.push('');
  md.push('```json');
  md.push(JSON.stringify(summary.recordStates, null, 2));
  md.push('```');
  md.push('');
  md.push('## 3. 功能分类（主路径 = 冷开 + 填一条）');
  md.push('');
  md.push('> - **实现中已没走到**：主路径覆盖率为 0，且直接进入二级页也覆盖不到（含无调用方的死代码）。');
  md.push('> - **应延后到第二入口**：主路径覆盖率为 0，但直接进入二级页能覆盖，说明它属于二级页功能。');
  md.push('> - **分支未覆盖**：功能整体在主路径被执行，但部分分支没有走到。');
  md.push('');
  for (const variant of ['ref', 'split']) {
    md.push(`### ${variant}`);
    md.push('');
    md.push('| 源码位置（版本无关） | 功能标记 | 主路径覆盖 | 直接进入二级页覆盖 | 分类 | 产物文件 |');
    md.push('|---|---|---|---|---|---|');
    md.push(featureTable(variant));
    md.push('');
  }
  md.push('## 4. 语句级复核：确认两类「未覆盖」的区别');
  md.push('');
  md.push('行级覆盖会把打包器合并到同一生成行的多个原始行算作部分覆盖，因此这里再用 CDP 块区间按原始字符位置判定：');
  md.push('**函数体是否执行**、**各语句/分支是否执行**。主路径取 `cold + record` 两段，直接进入二级页取该场景全部段。');
  md.push('');
  for (const variant of ['ref', 'split']) {
    md.push(`### ${variant}`);
    md.push('');
    md.push('| 功能 | 分类 | 主路径：函数体执行 | 主路径：语句命中 | 直接进入二级页：函数体执行 | 直接进入二级页：语句命中 | 主路径未走到的分支 |');
    md.push('|---|---|---|---|---|---|---|');
    const primary = new Map((summary.deepDive.primary[variant] ?? []).map((f) => [`${f.file}|${f.tag}`, f]));
    const secondary = new Map((summary.deepDive.secondary[variant] ?? []).map((f) => [`${f.file}|${f.tag}`, f]));
    for (const f of classification[variant]) {
      if (f.ratio === 1) continue;
      const p = primary.get(`${f.file}|${f.tag}`);
      const q = secondary.get(`${f.file}|${f.tag}`);
      if (!p && !q) continue;
      const cat = f.category === 'dead' ? '实现中已没走到' : f.category === 'deferred' ? '应延后到第二入口' : '分支未覆盖';
      const missingBranches = (p?.branches ?? []).filter((b) => !b.executed).map((b) => `L${b.line} ${b.snippet}`).slice(0, 3).join('<br>') || '—';
      const body = (d) => (d == null ? '—' : d.functionBodyExecuted ? '是' : '否');
      const stmts = (d) => (d == null ? '—' : `${d.statementsExecuted}/${d.statements}`);
      md.push(`| \`${f.tag}\` | ${cat} | ${body(p)} | ${stmts(p)} | ${body(q)} | ${stmts(q)} | ${missingBranches} |`);
    }
    md.push('');
  }
  md.push('## 5. 产物文件回查');
  md.push('');
  md.push('按「源文件 + 功能标记」回查，文件名与代码起止位置在两版不同也不影响对照。');
  md.push('');
  for (const variant of ['ref', 'split']) {
    md.push(`### ${variant} 产物`);
    md.push('');
    md.push('| 产物文件 | 入口/动态 | 字节 | 原始业务行 | 构建注入行 | 含源文件 |');
    md.push('|---|---|---|---|---|---|');
    for (const a of summary.artifacts[variant]) {
      md.push(
        `| \`${a.fileName}\` | ${a.isEntry ? '入口' : a.isDynamicEntry ? '动态入口' : '共享'} | ${a.bytes} | ${a.originalLines} | ${a.injectedLines} | ${a.sources.join('<br>')} |`,
      );
    }
    md.push('');
  }
  fs.writeFileSync(path.join(reportsDir, 'coverage-report.md'), md.join('\n'));
}
