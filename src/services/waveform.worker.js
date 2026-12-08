/**
 * 波形分析 Worker（后台线程）。
 *
 * 架构边界（经 Chrome/Firefox/WebKit 实测确认）：
 *  DedicatedWorker 全局没有 OfflineAudioContext / decodeAudioData ——
 *  Web Audio 里能进 worker 的只有 AudioWorklet（实时流处理）。
 *  因此整段解码放在主线程（原生实现，内部跑在浏览器音频线程，不占 JS 主线程），
 *  本 worker 只负责真正吃 JS CPU 的「分桶峰值 + 停顿检测」。
 *
 * 内存与取消保证：
 *  1. PCM 以 transferable 零拷贝移交进来，处理完本 worker 不保留任何引用，
 *     峰值小数组（~4KB/段）才 postMessage 回主线程；
 *  2. 每个阶段边界检查 cancel 令牌，被取消的任务尽快退出、不回传；
 *  3. worker 被 terminate 时其堆内全部缓冲随线程释放。
 *
 * 入站：
 *   { type: 'analyze', jobId, channelData: Float32Array(transfer), sampleRate, durationMs, buckets }
 *   { type: 'cancel', jobId }
 * 出站：
 *   { type: 'progress', jobId, phase, ratio }
 *   { type: 'done', jobId, peaks(transfer), pauses, durationMs, sampleRate }
 *   { type: 'aborted', jobId, stage }
 *   { type: 'error', jobId, message }
 */

const cancelled = new Set();

function post(msg) {
  self.postMessage(msg);
}

async function analyze({ jobId, channelData, sampleRate, durationMs, buckets }) {
  const isCancelled = () => cancelled.has(jobId);
  const mono = channelData; // 语音样例为单声道；多声道混音在主线程解码后完成
  const n = mono.length;

  // ---- 1. 分桶峰值（每桶取最大绝对值），分块 yield，保持取消响应 ----
  post({ type: 'stage', jobId, stage: 'peaks-start' });
  const peaks = new Float32Array(buckets);
  const chunk = Math.max(1, Math.floor(buckets / 20));
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b / buckets) * n);
    const end = Math.floor(((b + 1) / buckets) * n);
    let max = 0;
    for (let i = start; i < end; i++) {
      const v = Math.abs(mono[i]);
      if (v > max) max = v;
    }
    peaks[b] = max;
    if (b % chunk === 0) {
      if (isCancelled()) return post({ type: 'aborted', jobId, stage: 'peaks' });
      post({ type: 'progress', jobId, phase: 'peaks', ratio: b / buckets });
      await new Promise((r) => setTimeout(r, 0)); // 让消息循环处理 cancel
    }
  }
  if (isCancelled()) return post({ type: 'aborted', jobId, stage: 'peaks-done' });

  // ---- 2. 停顿检测：短窗 RMS + 滞后阈值，合并相邻静音窗 ----
  post({ type: 'stage', jobId, stage: 'pauses-start' });
  const windowSize = Math.floor(sampleRate * 0.02); // 20ms 窗
  const hop = Math.floor(sampleRate * 0.01);        // 10ms 步进
  // 阈值按本音频自身能量归一化，适应不同录音电平
  let globalPeak = 0;
  for (let i = 0; i < n; i += 100) {
    if (Math.abs(mono[i]) > globalPeak) globalPeak = Math.abs(mono[i]);
  }
  const onTh = Math.max(0.02, globalPeak * 0.12);  // 进入说话
  const offTh = Math.max(0.01, globalPeak * 0.05); // 退回静音（滞后，防抖）

  const pauses = [];
  let silent = true;
  let silenceStart = 0;
  for (let pos = 0; pos + windowSize <= n; pos += hop) {
    let sum = 0;
    for (let i = pos; i < pos + windowSize; i++) sum += mono[i] * mono[i];
    const rms = Math.sqrt(sum / windowSize);
    const time = pos / sampleRate;

    if (silent) {
      if (rms > onTh) {
        const len = time - silenceStart;
        // 只保留 0.25s~3s 的句间停顿；首尾静音不进列表
        if (len >= 0.25 && len <= 3 && silenceStart > 0.1) {
          pauses.push({
            start: round3(silenceStart),
            end: round3(time),
            durationMs: Math.round(len * 1000),
          });
        }
        silent = false;
      }
    } else if (rms < offTh) {
      silent = true;
      silenceStart = time;
    }
    if ((pos / hop) % 200 === 0) {
      if (isCancelled()) return post({ type: 'aborted', jobId, stage: 'pauses' });
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  post({
    type: 'done',
    jobId,
    peaks, // transfer 所有权，避免复制
    pauses,
    durationMs,
    sampleRate,
  }, [peaks.buffer]);
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

self.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    cancelled.add(msg.jobId);
    return;
  }
  if (msg.type === 'analyze') {
    cancelled.delete(msg.jobId);
    analyze(msg).catch((err) => {
      if (!cancelled.has(msg.jobId)) post({ type: 'error', jobId: msg.jobId, message: err.message });
    });
  }
};
