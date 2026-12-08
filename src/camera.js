// 摄像头来源封装：只在用户明确点击后调用 getUserMedia；
// 统一错误分类、轨道登记与彻底停止，避免重复开启留下多份视频工作。
import { mark, registry } from './telemetry.js';

export class CameraPermissionError extends Error {
  constructor(kind, name, message) {
    super(message);
    this.name = name || 'CameraPermissionError';
    this.kind = kind; // 'denied' | 'unavailable' | 'unsupported' | 'unknown'
  }
}

export function classifyMediaError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new CameraPermissionError('denied', name, err?.message || '摄像头权限被拒绝');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return new CameraPermissionError('unavailable', name, '没有找到可用的摄像头设备');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return new CameraPermissionError('unavailable', name, '摄像头被其他应用占用，无法读取');
  }
  if (name === 'AbortError') {
    return new CameraPermissionError('unavailable', name, '摄像头启动被中断');
  }
  return new CameraPermissionError('unknown', name || 'Error', err?.message || '摄像头启动失败');
}

export class CameraSource {
  constructor() {
    this.stream = null;
    this._trackRecs = [];
    this.stopped = false;
  }

  static isSupported() {
    return (
      typeof navigator !== 'undefined' &&
      !!navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
    );
  }

  // isCancelled() 由控制器提供：请求悬停期间用户已返回说明页时，
  // 迟到的流必须被立刻停掉，不能再挂到画面上。
  async start({ isCancelled = () => false } = {}) {
    if (!CameraSource.isSupported()) {
      throw new CameraPermissionError('unsupported', 'UnsupportedError', '当前浏览器不支持摄像头调用');
    }
    registry.cameraRequests += 1;
    const requestSeq = registry.cameraRequests;
    const t0 = performance.now();
    mark('camera:request-start', { requestSeq, t0 });

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user',
        },
        audio: false,
      });
    } catch (err) {
      registry.cameraErrors += 1;
      const classified = classifyMediaError(err);
      mark('camera:request-error', {
        requestSeq,
        errorName: classified.name,
        kind: classified.kind,
        message: classified.message,
        durationMs: Math.round(performance.now() - t0),
      });
      throw classified;
    }

    const requestMs = Math.round(performance.now() - t0);

    if (isCancelled() || this.stopped) {
      // 用户已经离开：释放这条迟到的流，不留轨道。
      this._releaseStream(stream, 'stale-after-cancel');
      mark('camera:stale-stream-stopped', { requestSeq, requestMs, trackCount: stream.getTracks().length });
      throw new CameraPermissionError('cancelled', 'CancelledError', '请求已取消');
    }

    this.stream = stream;
    registry.cameraSuccess += 1;
    registry.activeStreams += 1;
    registry.peakActiveStreams = Math.max(registry.peakActiveStreams, registry.activeStreams);

    for (const track of stream.getTracks()) {
      const rec = {
        id: track.id,
        label: track.label || 'camera-track',
        kind: track.kind,
        readyState: track.readyState,
        muted: track.muted,
        counted: false,
      };
      this._trackRecs.push(rec);
      registry.totalTracks += 1;
      registry.liveTracks += 1;
      track.addEventListener('ended', () => {
        rec.readyState = track.readyState;
        if (!rec.counted) {
          rec.counted = true;
          registry.liveTracks = Math.max(0, registry.liveTracks - 1);
        }
      });
    }

    mark('camera:request-ok', {
      requestSeq,
      requestMs,
      streamId: stream.id,
      tracks: this._trackRecs.map((t) => ({ id: t.id, label: t.label, kind: t.kind })),
    });
    return stream;
  }

  attachTo(video) {
    if (!this.stream) return;
    video.srcObject = this.stream;
    video.muted = true;
    video.playsInline = true;
    return video.play().catch((err) => {
      // 自动播放策略等情况下 play() 可能 reject；首帧仍可由 readyState 观察到。
      mark('camera:play-rejected', { message: err?.message || String(err) });
    });
  }

  _releaseStream(stream, reason) {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        /* 已停止的轨道忽略 */
      }
    }
    mark('camera:stream-released', { reason, streamId: stream.id });
  }

  stop(reason = 'user-return') {
    if (this.stopped && !this.stream) return { stoppedTracks: 0 };
    this.stopped = true;
    let stoppedTracks = 0;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        if (track.readyState !== 'ended') {
          try {
            track.stop();
            stoppedTracks += 1;
            // stop() 后 readyState 通常同步变为 ended；立即对账计数，
            // 不依赖异步 ended 事件是否在测试窗口内投递。
            const rec = this._trackRecs.find((r) => r.id === track.id);
            if (rec && !rec.counted) {
              rec.counted = true;
              rec.readyState = track.readyState;
              registry.liveTracks = Math.max(0, registry.liveTracks - 1);
            }
          } catch {
            /* ignore */
          }
        }
      }
      const stream = this.stream;
      this.stream = null;
      if (registry.activeStreams > 0) registry.activeStreams -= 1;
      mark('camera:stopped', { reason, stoppedTracks, streamId: stream.id });
    }
    return { stoppedTracks };
  }

  get trackRecords() {
    return this._trackRecs.map((t) => ({ ...t }));
  }
}
