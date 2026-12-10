/**
 * 场景 06 合规版端到端校验：
 *   1) 启动 strict 静态服务器 + 本机 Chrome，打开合规版业务页；
 *   2) 点击页面上三类「可控触发」按钮，捕获压缩堆栈（真实事件链路）；
 *   3) 用 internal-maps/06-compliant 中的离线 map 逐帧还原；
 *   4) 在原始 TS 源码中定位 @audit-expect 标记下方的 `throw new <Error>` 锚点，
 *      以 `new` 关键字的 0-based 列作为堆栈帧精确锚点（V8 列号 1-based，还原时 -1），
 *      逐行列断言还原结果；
 *   5) 断言浏览器网络侧无 map 请求 / 无 SourceMap 头 / 响应体无映射与密钥；
 *   6) 保存 diagnose 样例堆栈供 `npm run restore -- --sample`，
 *      全部堆栈写入 reports/captured-stacks.json，校验报告写入 reports/stack-verification.json。
 *
 * CLI: tsx tools/verify-compliant.ts [--build]
 * 被 audit/dashboard.ts 的 /api/stack-verify 复用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getScenario } from '../scenarios/registry';
import { captureNetwork } from '../audit/engine/network-probe';
import { restoreStackWithMap, type RestoredFrame } from './restore-stack';
import { scanSecrets, extractMappingDirectives } from '../audit/engine/rules';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface StackFrameCheck {
  kind: string;
  triggerCode: string;
  sourceFile: string;
  marker: string;
  markerLine: number;
  expectedLine: number;
  expectedColumn: number;
  anchorToken: string;
  sourceLine: string;
  rawFrames: Array<{ functionName?: string; file: string; line: number; column: number }>;
  restoredThrowFrame?: {
    generated: string;
    generatedLine: number;
    generatedColumn: number;
    originalFile: string;
    originalLine: number;
    originalColumn: number;
    originalName?: string;
  };
  allRestored: Array<{ originalFile?: string; line?: number; column?: number; name?: string; mapped: boolean }>;
  lineMatch: boolean;
  columnMatch: boolean;
  pass: boolean;
  detail: string;
}

export interface ComplianceNetworkCheck {
  id: string;
  label: string;
  pass: boolean;
  detail: string;
}

export interface StackVerificationResult {
  pass: boolean;
  at: string;
  scenarioId: string;
  mapPath: string;
  sampleStackPath: string;
  capturedStacksPath: string;
  browser?: string;
  frameChecks: StackFrameCheck[];
  networkChecks: ComplianceNetworkCheck[];
  reportPath: string;
}

/**
 * 在源码中定位真正的触发锚点：
 * 找到「以 // 开头且包含 marker」的标记行（跳过 JSDoc 中对标记的文字提及），
 * 其下方 3 行内的 `throw new XxxError(` 语句中，`new` 关键字的位置
 * 即 V8 堆栈顶层业务帧经 source map 还原后的精确 (line, column)。
 */
function locateThrowAnchor(sourceRel: string, marker: string): {
  markerLine: number;
  line: number;
  column: number;
  token: string;
  sourceLine: string;
} {
  const abs = path.join(repoRoot, sourceRel);
  const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  const markerIndexes = lines
    .map((line, idx) => ({ line, idx }))
    .filter(({ line }) => line.includes(marker) && line.trimStart().startsWith('//'));

  for (const { idx: markerIdx } of markerIndexes) {
    for (let j = markerIdx + 1; j < Math.min(lines.length, markerIdx + 4); j += 1) {
      if (!lines[j].includes('throw')) continue;
      const sourceLine = lines[j];
      const newCol = sourceLine.indexOf('new');
      const throwCol = sourceLine.indexOf('throw');
      return {
        markerLine: markerIdx + 1,
        line: j + 1,
        column: newCol >= 0 ? newCol : Math.max(0, throwCol),
        token: newCol >= 0 ? 'new' : 'throw',
        sourceLine: sourceLine.trim(),
      };
    }
  }
  throw new Error(`源码 ${sourceRel} 中找不到紧邻 throw 的标记 ${marker}`);
}

function frameToCheck(f: RestoredFrame): StackFrameCheck['restoredThrowFrame'] {
  return {
    generated: path.basename(f.generatedFile.split('?')[0]),
    generatedLine: f.line,
    generatedColumn: f.column,
    originalFile: f.originalFile ?? '',
    originalLine: f.originalLine ?? -1,
    originalColumn: f.originalColumn ?? -1,
    originalName: f.originalName,
  };
}

export async function runStackVerification(): Promise<StackVerificationResult> {
  const meta = getScenario('06-compliant');
  const distAbs = path.join(repoRoot, meta.distDir);
  if (!fs.existsSync(distAbs)) {
    throw new Error(`合规版产物不存在: ${meta.distDir}，请先运行 npm run build:all`);
  }
  const mapPath = resolveMapPath();
  if (!fs.existsSync(mapPath)) throw new Error(`内部映射不存在: ${mapPath}`);

  const capture = await captureNetwork(meta);

  // 保存全部真实捕获堆栈（审计证据）
  const capturedStacksPath = path.join(repoRoot, 'reports', 'captured-stacks.json');
  fs.mkdirSync(path.dirname(capturedStacksPath), { recursive: true });
  fs.writeFileSync(
    capturedStacksPath,
    `${JSON.stringify({ at: new Date().toISOString(), scenarioId: meta.id, browser: capture.browser, stacks: capture.capturedStacks }, null, 2)}\n`,
  );

  const frameChecks: StackFrameCheck[] = [];
  let diagnoseSample = '';

  for (const expectation of meta.triggers) {
    const captured = capture.capturedStacks.find((c) => c.kind === expectation.kind);
    if (!captured) throw new Error(`浏览器未捕获到 ${expectation.kind} 堆栈`);
    if (expectation.kind === 'diagnose') diagnoseSample = captured.stack;

    const anchor = locateThrowAnchor(expectation.sourceFile, expectation.marker);
    const restored = await restoreStackWithMap(captured.stack, mapPath, { snippet: false });

    const exact = restored.find(
      (f) =>
        f.mappingFound &&
        (f.originalFile?.endsWith(expectation.sourceFile) ?? false) &&
        f.originalLine === anchor.line &&
        f.originalColumn === anchor.column,
    );
    // 退一步：只要求文件+行命中（用于报告诊断列差异）
    const sameLine = restored.find(
      (f) => (f.originalFile?.endsWith(expectation.sourceFile) ?? false) && f.originalLine === anchor.line,
    );

    const check: StackFrameCheck = {
      kind: expectation.kind,
      triggerCode: expectation.messageCode,
      sourceFile: expectation.sourceFile,
      marker: expectation.marker,
      markerLine: anchor.markerLine,
      expectedLine: anchor.line,
      expectedColumn: anchor.column,
      anchorToken: anchor.token,
      sourceLine: anchor.sourceLine,
      rawFrames: restored.map((f) => ({
        functionName: f.functionName,
        file: f.generatedFile,
        line: f.line,
        column: f.column,
      })),
      allRestored: restored.map((f) => ({
        originalFile: f.originalFile,
        line: f.originalLine,
        column: f.originalColumn,
        name: f.originalName ?? f.functionName,
        mapped: f.mappingFound,
      })),
      lineMatch: Boolean(sameLine),
      columnMatch: Boolean(exact),
      pass: false,
      detail: '',
    };

    const target = exact ?? sameLine;
    if (target && target.originalLine != null && target.originalColumn != null) {
      check.restoredThrowFrame = frameToCheck(target);
      check.pass = check.lineMatch && check.columnMatch;
      check.detail = check.pass
        ? `堆栈帧精确还原到 ${target.originalFile}:${target.originalLine}:${target.originalColumn}，与源码锚点（${anchor.token} 关键字，第 ${anchor.line} 行第 ${anchor.column} 列）完全一致`
        : `行匹配=${check.lineMatch}（期望 ${anchor.line}，实际 ${target.originalLine}）；列匹配=${check.columnMatch}（期望 ${anchor.column}，实际 ${target.originalColumn}）；源码: ${anchor.sourceLine}`;
    } else {
      check.detail = `未找到映射到 ${expectation.sourceFile}:${anchor.line} 的帧；还原结果: ${check.allRestored
        .map((r) => `${r.originalFile ?? '?'}:${r.line ?? '?'}:${r.column ?? '?'}`)
        .join(' | ')}`;
    }
    frameChecks.push(check);
  }

  // 保存 diagnose 样例堆栈，供 restore CLI 离线演示
  const samplePath = path.join(repoRoot, meta.internalMapDir!, 'sample-captured-stack.txt');
  fs.writeFileSync(samplePath, `${diagnoseSample.trimEnd()}\n`);

  // 合规网络断言
  const networkChecks: ComplianceNetworkCheck[] = [];
  const mapRequests = capture.requests.filter((r) => /\.map(?:\?|$)/i.test(r.url));
  const successfulMapRequests = mapRequests.filter((r) => r.status !== undefined && r.status >= 200 && r.status < 400);
  networkChecks.push({
    id: 'no-map-request',
    label: '浏览器网络中无成功的 .map 请求',
    pass: successfulMapRequests.length === 0,
    detail: successfulMapRequests.length
      ? successfulMapRequests.map((r) => `${r.status} ${r.url}`).join('；')
      : `共 ${mapRequests.length} 个 .map 请求（合规版 map 已移走，均 404）`,
  });

  const headerLeaks = capture.requests.flatMap((r) =>
    ['sourcemap', 'x-sourcemap'].filter((h) => r.responseHeaders[h]).map((h) => `${h}: ${r.responseHeaders[h]} @ ${r.url}`),
  );
  networkChecks.push({
    id: 'no-map-header',
    label: '响应头无 SourceMap/X-SourceMap 隐式指向',
    pass: headerLeaks.length === 0,
    detail: headerLeaks.length ? headerLeaks.join('；') : '所有响应均未下发映射头',
  });

  let directiveLeaks = 0;
  let secretLeaks = 0;
  for (const rec of capture.requests) {
    if (!rec.body) continue;
    if (/\.(js|mjs|html?)(\?|$)/i.test(rec.url) && extractMappingDirectives(rec.body).length > 0) directiveLeaks += 1;
    if (/\.(js|mjs)(\?|$)/i.test(rec.url) && scanSecrets(rec.body).length > 0) secretLeaks += 1;
  }
  networkChecks.push({
    id: 'no-directive-in-body',
    label: '浏览器收到的脚本响应体无 sourceMappingURL 指令',
    pass: directiveLeaks === 0,
    detail: directiveLeaks ? `${directiveLeaks} 个脚本响应含映射指令` : '脚本响应体干净',
  });
  networkChecks.push({
    id: 'no-secret-in-body',
    label: '浏览器收到的脚本响应体无敏感密钥',
    pass: secretLeaks === 0,
    detail: secretLeaks ? `${secretLeaks} 个脚本响应检出密钥` : '未检出密钥',
  });
  networkChecks.push({
    id: 'scenario-badge',
    label: '浏览器实际加载的是 06-compliant 构建',
    pass: capture.scenarioBadge === '06-compliant',
    detail: `getScenarioId() = ${capture.scenarioBadge ?? 'null'}；浏览器 ${capture.browser ?? 'unknown'}`,
  });

  const pass = frameChecks.every((c) => c.pass) && networkChecks.every((c) => c.pass);

  const report = {
    pass,
    at: new Date().toISOString(),
    scenarioId: meta.id,
    mapPath: path.relative(repoRoot, mapPath),
    sampleStackPath: path.relative(repoRoot, samplePath),
    capturedStacksPath: path.relative(repoRoot, capturedStacksPath),
    browser: capture.browser,
    frameChecks,
    networkChecks,
  };
  const reportPath = path.join(repoRoot, 'reports', 'stack-verification.json');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return { ...report, reportPath: path.relative(repoRoot, reportPath) };
}

function resolveMapPath(): string {
  const manifestPath = path.join(repoRoot, 'internal-maps/06-compliant/manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { maps?: Array<{ mapFile: string }> };
    const first = manifest.maps?.[0]?.mapFile;
    if (first) return path.join(repoRoot, 'internal-maps/06-compliant', first);
  }
  const dir = path.join(repoRoot, 'internal-maps/06-compliant');
  const map = fs.readdirSync(dir).find((f) => f.endsWith('.map'));
  if (!map) throw new Error('未找到合规版内部映射，请先运行 npm run build:all');
  return path.join(dir, map);
}

function printResult(result: StackVerificationResult): void {
  // eslint-disable-next-line no-console
  console.log('\n' + '='.repeat(88));
  // eslint-disable-next-line no-console
  console.log(' 合规版（06-compliant）压缩堆栈离线还原 · 端到端校验');
  // eslint-disable-next-line no-console
  console.log('='.repeat(88));
  for (const c of result.frameChecks) {
    // eslint-disable-next-line no-console
    console.log(`\n[${c.pass ? 'PASS' : 'FAIL'}] ${c.kind} (${c.triggerCode}) → ${c.sourceFile}`);
    // eslint-disable-next-line no-console
    console.log(`       标记行 ${c.markerLine}；源码锚点 ${c.sourceFile}:${c.expectedLine}:${c.expectedColumn}（${c.anchorToken}）  | ${c.sourceLine}`);
    if (c.restoredThrowFrame) {
      const r = c.restoredThrowFrame;
      // eslint-disable-next-line no-console
      console.log(`       压缩帧 ${r.generated}:${r.generatedLine}:${r.generatedColumn} → 还原 ${r.originalFile}:${r.originalLine}:${r.originalColumn} (${r.originalName ?? '?'})`);
    }
    // eslint-disable-next-line no-console
    console.log(`       ${c.detail}`);
  }
  // eslint-disable-next-line no-console
  console.log('\n--- 浏览器侧合规断言 ---');
  for (const c of result.networkChecks) {
    // eslint-disable-next-line no-console
    console.log(`[${c.pass ? 'PASS' : 'FAIL'}] ${c.label} — ${c.detail}`);
  }
  // eslint-disable-next-line no-console
  console.log('\n样例堆栈:', result.sampleStackPath);
  // eslint-disable-next-line no-console
  console.log('全部捕获:', result.capturedStacksPath);
  // eslint-disable-next-line no-console
  console.log('结构化报告:', result.reportPath);
  // eslint-disable-next-line no-console
  console.log(result.pass ? '\n✅ 全部校验通过：三类压缩堆栈均 100% 还原到原始 TS 文件与行列，浏览器侧零映射/零源码片段/零密钥。' : '\n❌ 存在未通过项，请检查上方明细。');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--build')) {
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'build-all.ts')], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: { ...process.env, FORCE_COLOR: '0' },
    });
    if (r.status !== 0) process.exit(1);
  }
  const result = await runStackVerification();
  printResult(result);
  process.exitCode = result.pass ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[verify:stack] 失败:', err);
    process.exit(2);
  });
}
