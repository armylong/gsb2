/// <reference lib="webworker" />
import type { WorkerInMsg, WorkerOutMsg } from './protocol';

// 版本标记随构建注入：不同构建版本的 worker 内容必然不同（哈希可区分）
const BUILD_TAG = `${__BUILD_VARIANT__}@${__APP_VERSION__}:${__REVIEW_MARKER__}`;
(self as unknown as { __BUILD_TAG__: string }).__BUILD_TAG__ = BUILD_TAG;

// 解析在 Worker 内完成：几万行文本切分、数字化都不碰主线程，
// 主线程在慢链路加载期间仍可即时响应扫码枪输入。
let pending = '';
const ids: string[] = [];
const slots: number[] = [];
const times: number[] = [];
const dims: number[] = [];
let gridW = 0;
let gridD = 0;
let parsed = 0;
let lastEmit = 0;

function emitProgress(force = false): void {
  const now = Date.now();
  if (force || now - lastEmit >= 250) {
    lastEmit = now;
    const msg: WorkerOutMsg = { type: 'progress', parsed };
    (self as unknown as Worker).postMessage(msg);
  }
}

function consume(line: string): void {
  if (!line || line.startsWith('#')) {
    if (line.startsWith('#')) {
      const parts = line.slice(2).split(' ');
      gridW = Number(parts[0]);
      gridD = Number(parts[1]);
    }
    return;
  }
  const p = line.split('|');
  if (p.length !== 6) throw new Error(`数据行字段数错误: ${line.slice(0, 40)}`);
  ids.push(p[0]);
  times.push(Number(p[1]));
  slots.push(Number(p[2]));
  dims.push(Number(p[3]), Number(p[4]), Number(p[5]));
  parsed++;
  emitProgress();
}

function handle(text: string, flush: boolean): void {
  pending += text;
  let nl: number;
  while ((nl = pending.indexOf('\n')) >= 0) {
    const line = pending.slice(0, nl);
    pending = pending.slice(nl + 1);
    consume(line);
  }
  if (flush && pending.length) {
    consume(pending);
    pending = '';
  }
}

self.onmessage = (ev: MessageEvent<WorkerInMsg>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'chunk') {
      handle(msg.data, false);
    } else {
      handle('', true);
      // 扁平定型数组 + Transferable：零复制交还主线程，避免 4 万对象结构化克隆的长任务
      const out: WorkerOutMsg = {
        type: 'done',
        ids,
        slots: Uint32Array.from(slots),
        times: Float64Array.from(times),
        dims: Float32Array.from(dims),
        gridW,
        gridD,
        count: parsed,
      };
      (self as unknown as Worker).postMessage(out, [
        out.slots.buffer,
        out.times.buffer,
        out.dims.buffer,
      ]);
    }
  } catch (err) {
    const out: WorkerOutMsg = {
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
    (self as unknown as Worker).postMessage(out);
  }
};
