/**
 * 波形分析服务（主线程侧）。
 *
 * 混合架构（实测 DedicatedWorker 无 decodeAudioData 后的可行边界）：
 *  - fetch + decodeAudioData 在主线程：解码是浏览器原生实现，运行在浏览器音频
 *    线程而非 JS 主线程，26 秒样例实测约十几毫秒，不会挤占界面；
 *  - 峰值/停顿等 JS 密集计算在 Worker，PCM 通过 transferable 零拷贝移交，
 *    算完 worker 不保留任何缓冲；
 *  - 主线程拿到 AudioBuffer 后只做单声道提取（语音本身单声道），随即移交并丢引用。
 *
 * 任务隔离与内存保证：
 *  - 单 worker + jobId 令牌：重选音频先取消旧 job，迟到结果按令牌丢弃，
 *    峰值只可能上屏到自己的音频；
 *  - AbortController 在主线程可真正掐断在途 fetch；
 *  - 峰值缓存：重开同一段零下载、零解码；
 *  - 收起波形区 terminate worker，内存只剩每段约 4KB 峰值。
 */
import { mark } from './timeline.js';
import WorkerUrl from './waveform.worker.js?worker&url';

const BUCKETS = 1000;

export class WaveformService {
  constructor() {
    this.worker = null;
    this.currentJobId = 0;
    this.currentTrackId = null;
    this.abortController = null;
    this.decodeCtx = null;
    /** trackId -> { peaks, pauses, durationMs, decodeMs } */
    this.cache = new Map();
    // worker 回传的结果槽
    this._pendingResult = null;
    this._waiterResolve = null;
    this._waiterJobId = null;
    this._onProgress = null;
  }

  _ensureWorker() {
    if (this.worker) return;
    this.worker = new Worker(WorkerUrl, { type: 'module' });
    mark('worker', 'worker 已启动（仅承载峰值/停顿计算）', { url: WorkerUrl });
    this.worker.onmessage = (ev) => this._onMessage(ev.data);
    this.worker.onerror = (err) => {
      mark('worker', 'worker 异常', { message: err.message });
      this._fulfill({ ok: false, error: err.message });
    };
  }

  _getDecodeContext() {
    if (!this.decodeCtx) {
      // 长度 1 即可：decodeAudioData 与上下文长度无关，上下文只提供解码能力
      this.decodeCtx = new OfflineAudioContext(1, 1, 22050);
    }
    return this.decodeCtx;
  }

  _onMessage(msg) {
    // 令牌校验：旧任务的一切回传都丢弃
    if (msg.jobId !== this.currentJobId) {
      mark('worker', '丢弃过期任务回传', { jobId: msg.jobId, type: msg.type });
      return;
    }
    const trackId = this.currentTrackId;
    switch (msg.type) {
      case 'stage':
        mark('worker', `阶段: ${msg.stage}`, { trackId, jobId: msg.jobId });
        break;
      case 'progress':
        this._onProgress?.({ phase: msg.phase, ratio: msg.ratio });
        break;
      case 'done': {
        const result = {
          peaks: msg.peaks,
          pauses: msg.pauses,
          durationMs: msg.durationMs,
          decodeMs: this._lastDecodeMs,
          cached: false,
        };
        this.cache.set(trackId, result);
        mark('worker', '峰值/停顿计算完成', {
          trackId,
          buckets: msg.peaks.length,
          pauses: msg.pauses.length,
        });
        this._fulfill({ ok: true, result });
        break;
      }
      case 'aborted':
        mark('worker', '任务已在 worker 内中止', { trackId, stage: msg.stage });
        this._fulfill({ ok: false, aborted: true, stage: msg.stage });
        break;
      case 'error':
        mark('worker', '分析失败', { trackId, message: msg.message });
        this._fulfill({ ok: false, error: msg.message });
        break;
    }
  }

  /** worker 回传落地：有等待者直接唤醒，否则先存槽（防竞态） */
  _fulfill(outcome) {
    if (this._waiterResolve) {
      const resolve = this._waiterResolve;
      this._waiterResolve = null;
      this._pendingResult = null;
      resolve(outcome);
    } else {
      this._pendingResult = outcome;
    }
  }

  /** 等待 worker 回传；只接受当前 jobId 的结果，旧结果由 _onMessage 令牌拦掉 */
  _waitForWorkerResult(jobId) {
    if (this._pendingResult) {
      const r = this._pendingResult;
      this._pendingResult = null;
      return Promise.resolve(r);
    }
    return new Promise((resolve) => {
      this._waiterResolve = resolve;
      // jobId 仅用于调试可读性；真正的隔离在 _onMessage 的令牌校验
      this._waiterJobId = jobId;
    });
  }

  /**
   * 分析指定曲目。切换曲目时旧 job 自动作废。
   * @returns Promise<{ok, result?, aborted?, error?}>
   */
  async analyze(track) {
    // 缓存命中：不启动 worker、不发请求、不解码
    const hit = this.cache.get(track.id);
    if (hit) {
      this.currentJobId += 1;
      this.currentTrackId = track.id;
      mark('worker', '峰值缓存命中（跳过下载与解码）', { trackId: track.id });
      return { ok: true, result: { ...hit, cached: true } };
    }

    this._ensureWorker();
    this._cancelCurrent('切换音频，作废旧任务');

    const jobId = ++this.currentJobId;
    this.currentTrackId = track.id;
    const controller = new AbortController();
    this.abortController = controller;
    // 本任务专属的取消 Promise：只有这个 controller 的 abort 能 resolve 它，
    // 不会被后续其他任务的取消串号
    const abortPromise = new Promise((resolve) => {
      controller.signal.addEventListener('abort', () => {
        resolve({ ok: false, aborted: true, jobId });
      }, { once: true });
    });
    mark('worker', '提交波形分析任务', { trackId: track.id, jobId });

    try {
      // 1) 下载（主线程 fetch，可被 AbortController 真正掐断；优先走 HTTP 缓存）
      mark('worker', '阶段: fetch-start', { trackId: track.id });
      const res = await fetch(track.src, {
        signal: controller.signal,
        cache: 'force-cache',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (this._isStale(jobId)) return abortPromise;

      // 2) 解码（原生音频线程执行，计时落 decode 类事件）
      mark('worker', '阶段: decode-start（主线程 OfflineAudioContext）', { trackId: track.id });
      const t0 = performance.now();
      const audioBuffer = await this._getDecodeContext().decodeAudioData(buf.slice(0));
      const decodeMs = Math.round((performance.now() - t0) * 10) / 10;
      mark('decode', 'decodeAudioData 完成（原生音频线程）', {
        trackId: track.id,
        durationMs: decodeMs,
        sampleRate: audioBuffer.sampleRate,
      });
      if (this._isStale(jobId)) return abortPromise;

      // 3) 取单声道 PCM（多声道则混音到新数组），随后 AudioBuffer 立即失去引用
      const n = audioBuffer.length;
      const channels = audioBuffer.numberOfChannels;
      let mono;
      if (channels === 1) {
        mono = audioBuffer.getChannelData(0);
      } else {
        mono = new Float32Array(n);
        for (let c = 0; c < channels; c++) {
          const data = audioBuffer.getChannelData(c);
          for (let i = 0; i < n; i++) mono[i] += data[i] / channels;
        }
      }
      const sampleRate = audioBuffer.sampleRate;
      const durationMs = Math.round(audioBuffer.duration * 1000);

      // 4) 零拷贝移交 worker；此后主线程这份 mono 已 detach，不再占第二份内存
      this._lastDecodeMs = decodeMs;
      this.worker.postMessage(
        { type: 'analyze', jobId, channelData: mono, sampleRate, durationMs, buckets: BUCKETS },
        [mono.buffer],
      );

      // 5) worker 结果与本任务 abort 竞速，谁先结算用谁
      return await Promise.race([this._waitForWorkerResult(jobId), abortPromise]);
    } catch (err) {
      if (err.name === 'AbortError') {
        return { ok: false, aborted: true, jobId };
      }
      mark('worker', '分析失败', { trackId: track.id, message: err.message });
      return { ok: false, error: err.message };
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }

  _isStale(jobId) {
    return jobId !== this.currentJobId || this.abortController?.signal.aborted === true;
  }

  _cancelCurrent(reason) {
    if (this.abortController) {
      mark('worker', `取消当前任务：${reason}`, { trackId: this.currentTrackId });
      this.abortController.abort(); // 真正掐断主线程 fetch，并 resolve 该任务的 abortPromise
      this.abortController = null;
    }
    if (this.worker) {
      this.worker.postMessage({ type: 'cancel', jobId: this.currentJobId });
    }
    // 清掉结果槽与等待者；被取消的 analyze 会通过自己的 abortPromise 结算
    this._waiterResolve = null;
    this._waiterJobId = null;
    this._pendingResult = null;
  }

  /** 收起波形区：取消在途任务并销毁 worker，释放全部计算相关内存 */
  shutdown(reason = '收起波形区') {
    this._cancelCurrent(reason);
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      mark('worker', 'worker 已 terminate（线程内缓冲全部释放）', {});
    }
    this.currentJobId += 1; // 让任何尚未到达的回传全部失效
    this.currentTrackId = null;
  }

  get activeTrackId() {
    return this.currentTrackId;
  }

  getCacheStats() {
    return {
      cachedTracks: [...this.cache.keys()],
      cachedBytes: [...this.cache.values()].reduce(
        (s, r) => s + (r.peaks?.byteLength || 0), 0,
      ),
    };
  }
}
