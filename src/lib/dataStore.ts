// 数据层：清单 + 紧凑二进制解析、按需切片、代次令牌防迟到响应、改正版本状态。
import type { ChunkData, Manifest, NoticeRecord, PinnedSnapshot } from '../types';
import { cumulativeLengths } from './geometry';

interface ScheduleEntry {
  arriveMs: number;
  line: number;
  seg: number;
  version: number;
  voyage: number;
  seq: number;
}

const MAX_CACHED_CHUNKS = 48;

export class DataStore {
  manifest!: Manifest;
  cum: number[][] = [];
  /** 每线骨架：x,y,s 交织的 Float32Array */
  skeleton: Float32Array[] = [];
  /** 初始缺测标记 [line][seg] */
  initiallyMissing: Uint8Array[] = [];
  /** 实时可用性（改正单补段后置 1） */
  available: Uint8Array[] = [];
  /** 已收到的最新改正版本 [line][seg*(maxVer+1)*V + ver*V + voyage] */
  liveVersion: Uint8Array[] = [];
  /** 全量改正偏移表（v1..v3，v1 恒为 0），同 liveVersion 形状 */
  corrections: Float32Array[] = [];
  /** 固定视图解码后的版本表，null 表示实时模式 */
  pinnedVersions: Uint8Array[] | null = null;
  pinnedSnapshot: PinnedSnapshot | null = null;
  notices: NoticeRecord[] = [];
  chunksLoaded = 0;
  bytesLoaded = 0;
  staleDropped = 0;
  /** 模拟慢网：每个切片 fetch 额外延迟 ms */
  simulatedLatencyMs = 0;

  private schedule: ScheduleEntry[] = [];
  private cache = new Map<string, ChunkData>();
  private inflight = new Map<string, { gen: number; ctrl: AbortController; promise: Promise<ChunkData | null> }>();
  private generation = 0;
  private noticeTimer: number | null = null;
  private noticeIndex = 0;
  private noticeSpeedFactor = 1;
  /** >0 时忽略时刻表，按固定速率投递（压测：每秒 12 份） */
  private noticeRatePerSec = 0;

  get p() {
    return this.manifest.params;
  }

  private url(file: string): string {
    return `${import.meta.env.BASE_URL}data/${file}`;
  }

  async load(pinned: PinnedSnapshot | null): Promise<void> {
    const params = new URLSearchParams(location.search);
    this.simulatedLatencyMs = Number(params.get('lat') ?? 0) || 0;
    this.noticeSpeedFactor = Number(params.get('noticeSpeed') ?? 1) || 1;
    this.noticeRatePerSec = Number(params.get('noticeRate') ?? 0) || 0;
    this.pinnedSnapshot = pinned;

    const [manifestRes, skelRes, corrRes, schedRes] = await Promise.all([
      fetch(this.url('manifest.json')),
      fetch(this.url('skeleton.bin')),
      fetch(this.url('corrections.bin')),
      fetch(this.url('correction-schedule.bin')),
    ]);
    this.manifest = await manifestRes.json();
    const mp = this.p;

    const skelBytes = new Uint8Array(await skelRes.arrayBuffer());
    const skelAll = new Float32Array(skelBytes.buffer, skelBytes.byteOffset, skelBytes.byteLength / 4);
    const perLine = mp.skeletonSamplesPerLine * 3;
    for (let l = 0; l < mp.lineCount; l++) {
      this.skeleton.push(skelAll.slice(l * perLine, (l + 1) * perLine));
      this.cum.push(cumulativeLengths(this.manifest.lines[l].vertices));
      this.initiallyMissing.push(new Uint8Array(mp.segPerLine));
      this.available.push(new Uint8Array(mp.segPerLine).fill(1));
      const stride = (mp.maxCorrectionVersion + 1) * mp.voyageCount;
      // 初始为 0 = 尚未收到任何改正单；v1 单到达后才置 1
      this.liveVersion.push(new Uint8Array(mp.segPerLine * stride));
      this.corrections.push(new Float32Array(mp.segPerLine * stride));
    }
    for (const m of this.manifest.missingSegments) {
      this.initiallyMissing[m.line][m.seg] = 1;
      this.available[m.line][m.seg] = 0;
    }

    // 固定链接：解码 pin 时刻版本表，之后任何新改正单都不影响它
    if (pinned) {
      this.pinnedVersions = pinned.versionsB64.map((b64) =>
        Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
      );
    }

    // 改正表（仅 v2/v3 有记录，v1 偏移为 0）
    const corrBytes = new Uint8Array(await corrRes.arrayBuffer());
    const corrView = new DataView(corrBytes.buffer, corrBytes.byteOffset, corrBytes.byteLength);
    const recPerLine = mp.correctionsPerLine;
    for (let i = 0; i < corrBytes.byteLength / 8; i++) {
      const packed = corrView.getUint32(i * 8, true);
      const offset = corrView.getFloat32(i * 8 + 4, true);
      const seg = packed >> 3;
      const version = ((packed >> 1) & 0x3) + 2;
      const voyage = packed & 0x1;
      const line = Math.floor(i / recPerLine);
      this.corrections[line][this.offsetIndex(seg, version, voyage)] = offset;
    }

    // 时刻表
    const schedBytes = new Uint8Array(await schedRes.arrayBuffer());
    const schedView = new DataView(schedBytes.buffer, schedBytes.byteOffset, schedBytes.byteLength);
    for (let i = 0; i < schedBytes.byteLength / 8; i++) {
      const arriveMs = schedView.getUint32(i * 8, true);
      const packed = schedView.getUint32(i * 8 + 4, true);
      this.schedule.push({
        arriveMs,
        line: packed >>> 31,
        seg: (packed >>> 24) & 0x7f,
        version: ((packed >>> 22) & 0x3) + 1,
        voyage: (packed >>> 21) & 0x1,
        seq: packed & 0x1fffff,
      });
    }
  }

  offsetIndex(seg: number, version: number, voyage: number): number {
    return (
      seg * (this.p.maxCorrectionVersion + 1) * this.p.voyageCount +
      version * this.p.voyageCount +
      voyage
    );
  }

  /** 某 (区段,航次) 在给定版本表里的生效版本：各版本槽的最大值；无任何改正单时为 0 */
  private maxVersionAt(table: Uint8Array, seg: number, voyage: number): number {
    let max = 0;
    for (let ver = 0; ver <= this.p.maxCorrectionVersion; ver++) {
      const v = table[this.offsetIndex(seg, ver, voyage)];
      if (v > max) max = v;
    }
    return max;
  }

  /** 当前视图（实时/固定）下某点生效的改正版本；缺测返回 0 */
  effectiveVersionAt(line: number, index: number, voyage: number): number {
    const seg = Math.floor(index / this.p.segPoints);
    if (this.pinnedVersions) {
      // pin 时刻若该区段未到（版本 0），固定视图里永远保持缺测
      return this.maxVersionAt(this.pinnedVersions[line], seg, voyage);
    }
    if (!this.available[line][seg]) return 0;
    return this.maxVersionAt(this.liveVersion[line], seg, voyage);
  }

  /** 当前视图下某点生效深度（原始深度 + 当前版本偏移）；缺测返回 null */
  effectiveDepth(line: number, index: number, voyage: number, rawDepth: number): number | null {
    const version = this.effectiveVersionAt(line, index, voyage);
    if (version === 0) return null;
    const seg = Math.floor(index / this.p.segPoints);
    const offset = this.corrections[line][this.offsetIndex(seg, version, voyage)];
    return rawDepth + offset;
  }

  /** 应用一份改正单；乱序旧版到达时 outOfOrder=true 且不覆盖 */
  applyNotice(n: ScheduleEntry): NoticeRecord {
    const idx = this.offsetIndex(n.seg, n.version, n.voyage);
    // 乱序判定：与该 (区段,航次) 当前已收到的最高版本比，而不是同版本槽
    const currentMax = this.maxVersionAt(this.liveVersion[n.line], n.seg, n.voyage);
    const outOfOrder = n.version < currentMax;
    if (!outOfOrder) {
      this.liveVersion[n.line][idx] = n.version;
      // 同区段收到最高版本即视为补段数据到达
      if (this.initiallyMissing[n.line][n.seg] && n.version >= this.p.maxCorrectionVersion) {
        this.available[n.line][n.seg] = 1;
      }
    }
    const rec: NoticeRecord = {
      seq: n.seq,
      arriveMs: n.arriveMs,
      line: n.line,
      seg: n.seg,
      version: n.version,
      voyage: n.voyage,
      appliedAt: performance.now(),
      outOfOrder,
    };
    this.notices.push(rec);
    return rec;
  }

  /** 启动改正单投递；speedFactor 压缩时间轴，noticeRate 走固定速率（压测用） */
  startNoticePump(onNotice: (r: NoticeRecord) => void): void {
    if (this.noticeTimer !== null) return;
    this.noticeIndex = 0;
    const start = performance.now();
    const tick = () => {
      if (this.noticeRatePerSec > 0) {
        const due = Math.floor(((performance.now() - start) / 1000) * this.noticeRatePerSec);
        while (this.noticeIndex < this.schedule.length && this.noticeIndex < due) {
          onNotice(this.applyNotice(this.schedule[this.noticeIndex]));
          this.noticeIndex++;
        }
      } else {
        const elapsed = (performance.now() - start) * this.noticeSpeedFactor;
        // 一个 tick 可能捞起多份同时刻到达的改正单；
        // 先按 (arriveMs, seq) 排序再应用，保证乱序标记反映真实到达顺序
        const batch: ScheduleEntry[] = [];
        while (
          this.noticeIndex < this.schedule.length &&
          this.schedule[this.noticeIndex].arriveMs <= elapsed
        ) {
          batch.push(this.schedule[this.noticeIndex]);
          this.noticeIndex++;
        }
        batch.sort((a, b) => a.arriveMs - b.arriveMs || a.seq - b.seq);
        for (const n of batch) onNotice(this.applyNotice(n));
      }
      if (this.noticeIndex < this.schedule.length) {
        this.noticeTimer = window.setTimeout(tick, 50);
      } else {
        this.noticeTimer = null;
      }
    };
    tick();
  }

  get noticeTotal(): number {
    return this.schedule.length;
  }

  // ---- 切片按需加载，代次令牌防迟到 ----
  newGeneration(): number {
    this.generation++;
    return this.generation;
  }

  get currentGeneration(): number {
    return this.generation;
  }

  private chunkKey(line: number, voyage: number, chunk: number) {
    return `${line}:${voyage}:${chunk}`;
  }

  chunkOfIndex(index: number): number {
    return Math.floor(index / this.p.chunkPoints);
  }

  isChunkAvailable(line: number, chunk: number): boolean {
    const startSeg = Math.floor((chunk * this.p.chunkPoints) / this.p.segPoints);
    const endIdx = Math.min(this.p.pointsPerLine - 1, (chunk + 1) * this.p.chunkPoints - 1);
    const endSeg = Math.floor(endIdx / this.p.segPoints);
    for (let seg = startSeg; seg <= endSeg; seg++) {
      if (!this.available[line][seg]) return false;
    }
    return true;
  }

  async fetchChunk(line: number, voyage: number, chunk: number, gen: number): Promise<ChunkData | null> {
    const key = this.chunkKey(line, voyage, chunk);
    const hit = this.cache.get(key);
    if (hit) return hit;
    const flying = this.inflight.get(key);
    if (flying) return flying.promise;

    const file = this.manifest.files.chunkTemplate
      .replace('{line}', String(line))
      .replace('{voyage}', String(voyage))
      .replace('{chunk}', String(chunk));
    const ctrl = new AbortController();
    const promise = (async (): Promise<ChunkData | null> => {
      try {
        if (this.simulatedLatencyMs > 0) {
          await new Promise((r) => setTimeout(r, this.simulatedLatencyMs));
        }
        if (gen !== this.generation) {
          this.staleDropped++;
          return null;
        }
        const res = await fetch(this.url(file), { signal: ctrl.signal });
        if (gen !== this.generation) {
          this.staleDropped++;
          return null;
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        if (gen !== this.generation) {
          this.staleDropped++;
          return null;
        }
        const count = buf.byteLength / this.p.pointRecordBytes;
        const f32 = new Float32Array(buf.buffer, buf.byteOffset, count * 4);
        const u32 = new Uint32Array(buf.buffer, buf.byteOffset, count * 5);
        const data: ChunkData = {
          line,
          voyage,
          chunk,
          xs: new Float32Array(count),
          ys: new Float32Array(count),
          ss: new Float32Array(count),
          depths: new Float32Array(count),
          ids: new Uint32Array(count),
        };
        for (let i = 0; i < count; i++) {
          data.xs[i] = f32[i * 5];
          data.ys[i] = f32[i * 5 + 1];
          data.ss[i] = f32[i * 5 + 2];
          data.depths[i] = f32[i * 5 + 3];
          data.ids[i] = u32[i * 5 + 4];
        }
        this.chunksLoaded++;
        this.bytesLoaded += buf.byteLength;
        this.cache.set(key, data);
        if (this.cache.size > MAX_CACHED_CHUNKS) {
          const oldest = this.cache.keys().next().value;
          if (oldest) this.cache.delete(oldest);
        }
        return data;
      } catch (err) {
        if ((err as Error).name === 'AbortError') {
          this.staleDropped++;
          return null;
        }
        throw err;
      } finally {
        this.inflight.delete(key);
        this.controllers.delete(ctrl);
      }
    })();
    this.inflight.set(key, { gen, ctrl, promise });
    this.controllers.add(ctrl);
    return promise;
  }

  private controllers = new Set<AbortController>();

  /** 换代：中止在途请求，迟到响应即使回来也会因代次不符被丢弃 */
  abortInflight(): void {
    for (const c of this.controllers) c.abort();
    this.controllers.clear();
  }

  /** 显式下载原始深度（1MiB/线航次），仅在用户点击时发生 */
  async fetchRaw(line: number, voyage: number): Promise<Float32Array> {
    const file = this.manifest.files.rawTemplate
      .replace('{line}', String(line))
      .replace('{voyage}', String(voyage));
    const res = await fetch(this.url(file));
    const buf = new Uint8Array(await res.arrayBuffer());
    this.bytesLoaded += buf.byteLength;
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  }

  /** 显式下载模拟原始回波，仅在用户点击时发生 */
  async fetchEcho(line: number, voyage: number): Promise<ArrayBuffer> {
    const file = this.manifest.files.echoTemplate
      .replace('{line}', String(line))
      .replace('{voyage}', String(voyage));
    const res = await fetch(this.url(file));
    const buf = await res.arrayBuffer();
    this.bytesLoaded += buf.byteLength;
    return buf;
  }
}
