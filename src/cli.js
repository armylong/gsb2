'use strict';

const fs = require('fs');
const { LayoutIndex } = require('./index');

const USAGE = `用法: slm [选项] [文件...]

解析舞美灯位清单（连续输入中可混排多个场景），输出场景/灯位/引用关系。

选项:
  --json            输出完整 JSON（场景、灯位、别名、诊断）
  --check           只做校验，按 exit code 返回（有错误或未完成场景则为非 0）
  --chunk N         按 N 字节切成块喂入（复现分块导入；验证与整份导入）
  --stats           输出内存与计数统计
  --no-retain-notes  不保留说明原文（默认即不保留，显式以便脚本调用）
  --help            显示本帮助

不带文件时从标准输入读取；文件以 - 表示标准输入。
`;

function parseArgs(argv) {
  const opts = { json: false, check: false, chunk: 0, stats: false, notes: false, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--check') opts.check = true;
    else if (a === '--stats') opts.stats = true;
    else if (a === '--no-retain-notes') opts.notes = false;
    else if (a === '--retain-notes') opts.notes = true;
    else if (a === '--chunk') opts.chunk = Number(argv[++i]);
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '-') opts.files.push('-');
    else if (a.startsWith('-')) throw new Error(`未知选项: ${a}`);
    else opts.files.push(a);
  }
  return opts;
}

async function* readInput(files) {
  const sources = files.length === 0 ? ['-'] : files;
  for (const f of sources) {
    if (f === '-') {
      for await (const chunk of process.stdin) yield chunk;
    } else {
      const stream = fs.createReadStream(f);
      for await (const chunk of stream) yield chunk;
    }
  }
}

function installPipeGuard() {
  process.stdout.on('error', (e) => {
    if (e && e.code === 'EPIPE') process.exit(0);
    throw e;
  });
}

async function runCli(argv) {
  installPipeGuard();
  let opts;
  try { opts = parseArgs(argv); } catch (e) {
    process.stderr.write(e.message + '\n' + USAGE);
    process.exitCode = 2;
    return;
  }
  if (opts.help) { process.stdout.write(USAGE); return; }

  const index = new LayoutIndex(new (require('./parser').LayoutParser)({ retainNoteText: opts.notes }));

  if (opts.chunk > 0) {
    // Re-slice the concatenated input into fixed-size chunks.
    const parts = [];
    for await (const chunk of readInput(opts.files)) parts.push(chunk);
    const all = Buffer.concat(parts);
    for (let i = 0; i < all.length; i += opts.chunk) index.feed(all.subarray(i, i + opts.chunk));
  } else {
    for await (const chunk of readInput(opts.files)) index.feed(chunk);
  }
  index.finish();

  if (opts.json) {
    const payload = {
      scenarios: index.scenarios(),
      detail: index.scenarios().map((s) => index.scenario(s.name)),
      diagnostics: index.diagnostics(),
      report: index.report(),
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  } else {
    printHuman(index);
  }

  if (opts.stats) {
    const m = index.memoryReport();
    process.stdout.write(JSON.stringify({ memory: m }, null, 2) + '\n');
  }

  if (opts.check) {
    const incomplete = index.scenarios().filter((s) => s.state !== 'complete').length;
    process.exitCode = incomplete > 0 ? 1 : 0;
  }
}

function printHuman(index) {
  const w = (s) => {
    try { process.stdout.write(s + '\n'); } catch (_e) { /* downstream closed */ }
  };
  const rows = index.scenarios();
  const complete = rows.filter((r) => r.state === 'complete');
  w(`场景: ${rows.length} 共，${complete.length} 可执行`);
  for (const r of rows) {
    w(`  [${r.state}] ${r.name}  (line ${r.declared.line})` +
      (r.state === 'complete' ? `  ${r.fixtures} 灯位 / ${r.aliases} 引用` : `  — ${r.reason}`));
  }
  const diags = index.report();
  if (diags.length) {
    w('');
    w('问题:');
    for (const d of diags) w(`  ${d.location}  ${d.code}  ${d.message}`);
  }
}

module.exports = { runCli };
