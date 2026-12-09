/**
 * 超长流性能 / 内存基准（零依赖，直接 node scripts/bench.ts 运行）。
 *
 * 验证：
 *  - 几十 MB 输入下耗时随长度线性、吞吐稳定；
 *  - 解析器内部候选缓冲始终有界；
 *  - 裸 StreamParser（不累积正文）的 RSS / heap 不随流长度增长；
 *  - 同一流整串解析与分块解析结果等价。
 *
 * 可选：node --expose-gc scripts/bench.ts 可在采样前手动 GC，读数更干净。
 */

import { StreamParser, parseFull, ResultAccumulator, splitStringRandom } from '../src/index.ts';

function makeUnit(i: number): string {
  return [
    `第 ${i} 段正文：比较 ${i} < ${i + 1}，伪标签 <div>${i}</div>。`,
    '```',
    `<tool_call name="fake_demo" id="fake-${i}">{"v":${i}}</tool_call>`,
    '```',
    `<think>思考单元 ${i}：中文与 😀 和 \\u4e2d，a<b。</think>`,
    `<tool_call name="work" id="work-${i}" attr="未知-${i}">`,
    `{"i":${i},"name":"任务${i}","tags":["a<b","c>d"],"meta":{"ok":true,"pad":"${'x'.repeat(256)}"}}`,
    `</tool_call>`,
    '',
  ].join('\n');
}

function makeStream(units: number): string {
  const parts: string[] = [];
  for (let i = 0; i < units; i++) parts.push(makeUnit(i));
  return parts.join('');
}

function memMb(): { rss: number; heapUsed: number; heapTotal: number } {
  const m = process.memoryUsage();
  return {
    rss: Math.round(m.rss / 1024 / 1024),
    heapUsed: Math.round(m.heapUsed / 1024 / 1024),
    heapTotal: Math.round(m.heapTotal / 1024 / 1024),
  };
}

function runBare(stream: string, chunkSize: number, label: string): {
  ms: number;
  tools: number;
  maxBuf: number;
  samples: Array<{ at: number; mem: ReturnType<typeof memMb> }>;
} {
  const parser = new StreamParser();
  let tools = 0;
  let maxBuf = 0;
  parser.onToolEnd(() => tools++);

  const samples: Array<{ at: number; mem: ReturnType<typeof memMb> }> = [];
  if (globalThis.gc) globalThis.gc();
  const startMem = memMb();
  const sampleStride = 256 * 1024; // 每 256K 字符采样一次，与分片大小无关

  const t0 = performance.now();
  let nextSample = 0;
  for (let i = 0; i < stream.length; i += chunkSize) {
    parser.push(stream.slice(i, i + chunkSize));
    const bufLen = (parser as unknown as { buf: string }).buf.length;
    if (bufLen > maxBuf) maxBuf = bufLen;
    if (i >= nextSample) {
      samples.push({ at: i, mem: memMb() });
      nextSample += sampleStride;
    }
  }
  const final = parser.end();
  const ms = performance.now() - t0;
  if (globalThis.gc) globalThis.gc();
  const endMem = memMb();

  const mib = stream.length / 1024 / 1024;
  console.log(
    `\n[${label}] ${stream.length.toLocaleString()} chars (~${mib.toFixed(1)} MiB UTF-16), ` +
      `chunk=${chunkSize}`,
  );
  console.log(
    `  耗时 ${ms.toFixed(0)} ms  吞吐 ${(mib / (ms / 1000)).toFixed(1)} MiB/s  ` +
      `工具调用 ${final.toolCallCount}（事件计数 ${tools}）  issue ${final.issueCount}`,
  );
  console.log(`  最大内部候选缓冲 ${maxBuf} chars（上限阈值 65536+）`);
  console.log(`  内存 start=${JSON.stringify(startMem)} end=${JSON.stringify(endMem)}`);
  console.log('  堆采样(heapUsed MB): ' + samples.map((s) => `${s.mem.heapUsed}@${(s.at / 1e6).toFixed(1)}M`).join(' '));
  return { ms, tools: final.toolCallCount, maxBuf, samples };
}

function main(): void {
  const UNITS = Number(process.env.BENCH_UNITS ?? 60_000); // ~33MB
  console.log(`生成基准流：${UNITS} 个重复单元 ...`);
  const stream = makeStream(UNITS);
  const utf8MiB = new TextEncoder().encode(stream).length / 1024 / 1024;
  console.log(`流长度 ${stream.length.toLocaleString()} 字符，UTF-8 约 ${utf8MiB.toFixed(1)} MiB`);

  // 1) 4KB 常规分片
  const r1 = runBare(stream, 4096, '4KB 分片');

  // 2) 极小分片（16 字符）考验分片开销与线性
  const head = stream.slice(0, Math.min(stream.length, 4_000_000));
  const r2 = runBare(head, 16, '16 字符分片（前 4M 字符）');

  // 3) 随机分片 + accumulator 归并，并与整串解析等价
  console.log('\n[等价性] 整串 parseFull vs 随机分片 ResultAccumulator ...');
  const sample = stream.slice(0, 2_000_000);
  const whole = parseFull(sample);
  const chunks = splitStringRandom(sample, 20240607, 1, 4096);
  const acc = new ResultAccumulator();
  for (const c of chunks) acc.push(c);
  const chunked = acc.end();
  const sameTools =
    whole.toolCalls.length === chunked.toolCalls.length &&
    whole.toolCalls.every((t, i) => JSON.stringify(t.params) === JSON.stringify(chunked.toolCalls[i].params));
  const sameText = whole.content === chunked.content && whole.reasoning === chunked.reasoning;
  console.log(`  工具数 whole=${whole.toolCalls.length} chunked=${chunked.toolCalls.length}；参数等价=${sameTools}；文本等价=${sameText}`);

  // 结论判定
  const ok =
    r1.tools === UNITS &&
    r1.maxBuf < 70_000 &&
    r2.tools > 7000 &&
    sameTools &&
    sameText;
  console.log(`\n${ok ? 'BENCH PASS ✅' : 'BENCH FAIL ❌'}`);
  if (!ok) process.exitCode = 1;
}

main();
