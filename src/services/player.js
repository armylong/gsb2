/**
 * 普通试听服务：单个 <audio> 元素 + preload="metadata"。
 *
 * 资源时序保证：
 *  - 页面加载时不设 src，零音频请求（修复「没点播放就开始解码」的旧问题）；
 *  - selectTrack() 才赋 src，浏览器按 metadata 策略只拉取 moov/头部，
 *    拿到 duration 后即可跳进度，不会整段下载；
 *  - play() 才进入媒体播放管线，音频解码由浏览器后台线程流式完成，
 *    不经过 Web Audio、不在 JS 堆里产生 AudioBuffer。
 */
import { mark } from './timeline.js';

export class PlayerService {
  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'metadata';
    this.track = null;
    this._onTimeUpdate = null;
    this._onStateChange = null;

    const a = this.audio;
    a.addEventListener('loadstart', () => mark('media', 'loadstart（开始取音频元数据）', { trackId: this.track?.id }));
    a.addEventListener('loadedmetadata', () => {
      mark('media', 'loadedmetadata（已可定位/跳进度）', {
        trackId: this.track?.id,
        durationMs: Math.round(a.duration * 1000),
      });
      this._onStateChange?.();
    });
    a.addEventListener('canplay', () => mark('media', 'canplay（缓冲够开播）', { trackId: this.track?.id }));
    a.addEventListener('playing', () => mark('media', 'playing（现在能听到声音）', { trackId: this.track?.id }));
    a.addEventListener('pause', () => mark('media', 'pause', { trackId: this.track?.id, currentMs: Math.round(a.currentTime * 1000) }));
    a.addEventListener('seeked', () => mark('media', 'seeked（跳转完成）', { trackId: this.track?.id, currentMs: Math.round(a.currentTime * 1000) }));
    a.addEventListener('error', () => mark('media', '音频错误', {
      trackId: this.track?.id,
      code: a.error?.code,
    }));
    a.addEventListener('timeupdate', () => this._onTimeUpdate?.(a.currentTime, a.duration));
  }

  /** 点选曲目：此刻才产生第一个音频网络请求（metadata 范围） */
  selectTrack(track) {
    if (this.track?.id === track.id) return;
    this.track = track;
    mark('media', 'selectTrack（设置 src，preload=metadata）', { trackId: track.id });
    this.audio.src = track.src;
    this.audio.load();
  }

  async play() {
    if (!this.track) return;
    mark('media', '调用 play()', { trackId: this.track.id });
    try {
      await this.audio.play();
    } catch (err) {
      mark('media', 'play() 被拒绝', { message: err.message });
    }
  }

  pause() {
    this.audio.pause();
  }

  toggle() {
    if (this.audio.paused) return this.play();
    this.pause();
  }

  seek(ratioOrSeconds, isRatio = true) {
    if (!Number.isFinite(this.audio.duration)) return;
    const t = isRatio ? ratioOrSeconds * this.audio.duration : ratioOrSeconds;
    mark('media', '请求 seek', { trackId: this.track?.id, targetMs: Math.round(t * 1000) });
    this.audio.currentTime = Math.min(Math.max(0, t), this.audio.duration);
  }

  seekToSeconds(sec) {
    this.seek(sec, false);
  }

  get isPlaying() {
    return !this.audio.paused && !this.audio.ended;
  }

  get currentTime() {
    return this.audio.currentTime;
  }

  get duration() {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
  }
}
