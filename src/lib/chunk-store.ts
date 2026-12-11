/**
 * 分片存储 / 抓取层。
 *
 * 职责：
 *  - 用 HTTP Range 只拉当前需要的 2s 分片，不下载整条录音；
 *  - 成功解码的分片按 (版本, 分片号) 缓存，断线后仍可离线试听（要求 3）；
 *  - 每次抓取带会话代号 sessionId：会话过期的响应一律丢弃，且新会话 abort 旧请求，
 *    慢网下"先点的请求后到"也不会用旧位置/旧版本发声（要求 2 的竞态条件）；
 *  - 网络失败与明确缺录是两条路径：缺录由 timeline 分段判定，不经过网络；
 *    抓取失败进入 failed 状态并保留可重试入口，绝不冒充"可播"。
 */
import { decodePcm16, parseWavHeader, type PcmContainer } from './wav';

export type ChunkState = 'idle' | 'loading' | 'ready' | 'failed';

interface ChunkEntry {
  state: ChunkState;
  pcm?: ArrayBuffer; // WAV data 块起始的 PCM 字节
  header?: PcmContainer;
  controller: AbortController | null;
  attemptSession: number;
  waiters: Array<(result: ChunkState) => void>;
  failReason: string;
}

export type NetworkProbe = () => boolean;

export interface NetworkFetchInfo {
  url: string;
  bytes: number;
  sessionId: number;
  stale: boolean;
}

export class ChunkStore {
  private stores = new Map<string, Map<number, ChunkEntry>>();
  private baseUrl: string;
  private ctx: BaseAudioContext;
  private isOnline: NetworkProbe;
  private pcmSampleRate: number;
  private latestSession = 0;
  /** 测试钩子：每次真实网络返回后回调（含字节数、会话是否已过期） */
  onNetworkFetch: ((info: NetworkFetchInfo) => void) | null = null;

  constructor(
    ctx: BaseAudioContext,
    baseUrl: string,
    isOnline: NetworkProbe,
    pcmSampleRate = 16000,
  ) {
    this.ctx = ctx;
    this.baseUrl = baseUrl;
    this.isOnline = isOnline;
    this.pcmSampleRate = pcmSampleRate;
  }

  /** Range 分片从 WAV data 块开始，无 RIFF 头：构造对应的合成头 */
  private rangeHeader(byteLength: number): PcmContainer {
    return {
      sampleRate: this.pcmSampleRate,
      channels: 1,
      bitsPerSample: 16,
      audioFormat: 1,
      dataOffset: 0,
      dataByteLength: byteLength,
    };
  }

  private mapFor(version: string): Map<number, ChunkEntry> {
    let m = this.stores.get(version);
    if (!m) {
      m = new Map();
      this.stores.set(version, m);
    }
    return m;
  }

  getState(version: string, index: number): ChunkState {
    return this.mapFor(version).get(index)?.state ?? 'idle';
  }

  cachedCount(version: string): number {
    let n = 0;
    for (const e of this.mapFor(version).values()) if (e.state === 'ready') n++;
    return n;
  }

  /** 同步取已解码分片；未就绪返回 null（不会触发网络） */
  getBuffer(version: string, index: number): AudioBuffer | null {
    const e = this.mapFor(version).get(index);
    if (!e || e.state !== 'ready' || !e.pcm || !e.header) return null;
    return decodePcm16(this.ctx, e.pcm, e.header);
  }

  failReason(version: string, index: number): string {
    return this.mapFor(version).get(index)?.failReason ?? '';
  }

  /**
   * 测试专用：用已抓取的 WAV 字节直接灌入缓存（绕过网络），
   * 供 OfflineAudioContext 确定性时序复算使用。
   */
  injectWav(version: string, index: number, wavBytes: ArrayBuffer): void {
    const header = parseWavHeader(wavBytes);
    this.mapFor(version).set(index, {
      state: 'ready',
      header,
      pcm: wavBytes.slice(header.dataOffset),
      controller: null,
      attemptSession: this.latestSession,
      waiters: [],
      failReason: '',
    });
  }

  /**
   * 测试专用：注入 Range 抓到的裸 PCM 分片（无 RIFF 头），补合成头。
   * 时序复算只依赖 sampleRate 与 PCM 帧，dataByteLength 用实际长度即可。
   */
  injectPcmRange(version: string, index: number, pcmBytes: ArrayBuffer, sampleRate: number): void {
    const header: PcmContainer = {
      sampleRate,
      channels: 1,
      bitsPerSample: 16,
      audioFormat: 1,
      dataOffset: 0,
      dataByteLength: pcmBytes.byteLength,
    };
    this.mapFor(version).set(index, {
      state: 'ready',
      header,
      pcm: pcmBytes,
      controller: null,
      attemptSession: this.latestSession,
      waiters: [],
      failReason: '',
    });
  }

  /** 新会话：登记最新代号并 abort 所有旧会话在途请求（迟到响应将被丢弃） */
  bumpSession(sessionId: number): void {
    this.latestSession = sessionId;
    for (const map of this.stores.values()) {
      for (const e of map.values()) {
        if (e.state === 'loading' && e.controller && e.attemptSession < sessionId) {
          e.controller.abort();
        }
      }
    }
  }

  /**
   * 确保分片就绪。
   * 返回：
   *  cached  — 命中已缓存分片（不产生流量）
   *  ready   — 本次网络抓取成功
   *  failed  — 网络/服务端错误（区别于缺录）
   *  offline — 当前离线
   *  stale   — 响应到达时会话已过期，内容已丢弃，绝不发声
   */
  async ensure(
    version: string,
    index: number,
    opts: { urlPath: string; startByte: number; endByteExclusive: number; sessionId: number },
  ): Promise<'ready' | 'cached' | 'failed' | 'stale' | 'offline'> {
    const map = this.mapFor(version);
    const existing = map.get(index);
    if (existing?.state === 'ready') return 'cached';
    if (existing?.state === 'loading' && existing.attemptSession === opts.sessionId) {
      return new Promise((resolve) => {
        existing.waiters.push((state) => {
          if (state === 'ready') resolve('cached');
          else if (opts.sessionId !== this.latestSession) resolve('stale');
          else resolve(this.isOnline() ? 'failed' : 'offline');
        });
      });
    }
    // 显式离线：不触网，直接 offline（已 ready 的分片在函数开头已 cached 返回）
    if (!this.isOnline()) return 'offline';

    const controller = new AbortController();
    const entry: ChunkEntry = {
      state: 'loading',
      controller,
      attemptSession: opts.sessionId,
      waiters: [],
      failReason: '',
    };
    map.set(index, entry);

    const settle = (state: ChunkState): 'ready' | 'failed' | 'stale' | 'offline' => {
      entry.state = state;
      entry.controller = null;
      const waiters = entry.waiters.splice(0);
      for (const w of waiters) w(state);
      if (state === 'ready') return 'ready';
      if (opts.sessionId !== this.latestSession) return 'stale';
      return this.isOnline() ? 'failed' : 'offline';
    };

    try {
      const url = `${this.baseUrl.replace(/\/$/, '')}/${opts.urlPath.replace(/^\//, '')}`;
      const resp = await fetch(url, {
        headers: { Range: `bytes=${opts.startByte}-${opts.endByteExclusive - 1}` },
        signal: controller.signal,
        cache: 'no-store',
      });
      // 只接受 206 分片响应。200 意味着服务端忽略了 Range、回了整条 WAV，
      // 若缓存会把整条录音当分片、播放位置整体错位（声音前移到文件开头）。
      if (resp.status !== 206) {
        throw new Error(`期望分片 206 响应，实际 HTTP ${resp.status}（服务端可能不支持 Range）`);
      }
      const buf = await resp.arrayBuffer();
      const expected = opts.endByteExclusive - opts.startByte;
      if (buf.byteLength !== expected) {
        throw new Error(`分片字节数不符：期望 ${expected}，实得 ${buf.byteLength}`);
      }
      const stale = opts.sessionId !== this.latestSession;
      this.onNetworkFetch?.({
        url: opts.urlPath,
        bytes: buf.byteLength,
        sessionId: opts.sessionId,
        stale,
      });
      if (stale) {
        // 迟到响应：明确丢弃，不写缓存、不发声
        entry.state = 'idle';
        entry.controller = null;
        for (const w of entry.waiters.splice(0)) w('idle');
        return 'stale';
      }
      // Range 分片无 RIFF 头：优先按完整 WAV 解析，失败则按裸 PCM 补合成头
      let header: PcmContainer;
      let pcm: ArrayBuffer;
      try {
        header = parseWavHeader(buf);
        pcm = buf.slice(header.dataOffset);
      } catch {
        header = this.rangeHeader(buf.byteLength);
        pcm = buf;
      }
      entry.header = header;
      entry.pcm = pcm;
      return settle('ready');
    } catch (err) {
      if (opts.sessionId !== this.latestSession) {
        entry.state = 'idle';
        entry.controller = null;
        for (const w of entry.waiters.splice(0)) w('idle');
        return 'stale';
      }
      const aborted = err instanceof DOMException && err.name === 'AbortError';
      entry.failReason = aborted ? 'aborted' : err instanceof Error ? err.message : String(err);
      if (aborted) {
        entry.state = 'idle';
        entry.controller = null;
        for (const w of entry.waiters.splice(0)) w('idle');
        return 'stale';
      }
      // settle 内部已按 isOnline() 归类为 offline 或 failed
      return settle('failed');
    }
  }
}
