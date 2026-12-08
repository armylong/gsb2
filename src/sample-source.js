// 内置本地样片来源：仓库自带的合成视频帧（PNG 序列 + WebM/MP4），
// 不依赖摄像头与网络。与摄像头共用同一个 <video> 和 AlignmentStage。
import { mark } from './telemetry.js';

export const SAMPLE_WEBM = 'assets/sample/mirror-sample.webm';
export const SAMPLE_MP4 = 'assets/sample/mirror-sample.mp4';
export const SAMPLE_MANIFEST = 'assets/sample/manifest.json';

export function pickSampleUrl(videoEl) {
  // Chrome 优先 WebM/VP9；不支持时退回 H.264 MP4。
  if (videoEl?.canPlayType) {
    if (videoEl.canPlayType('video/webm; codecs="vp9"') === 'probably') return SAMPLE_WEBM;
    if (videoEl.canPlayType('video/webm; codecs="vp8"') !== '') return SAMPLE_WEBM;
    if (videoEl.canPlayType('video/mp4; codecs="avc1.42E01E"') !== '') return SAMPLE_MP4;
  }
  return SAMPLE_WEBM;
}

export class SampleSource {
  constructor() {
    this.url = null;
    this.manifest = null;
    this.attached = false;
  }

  async loadManifest() {
    if (this.manifest) return this.manifest;
    try {
      const res = await fetch(SAMPLE_MANIFEST);
      if (res.ok) this.manifest = await res.json();
    } catch (err) {
      mark('sample:manifest-failed', { message: err?.message || String(err) });
    }
    return this.manifest;
  }

  async attachTo(video) {
    await this.loadManifest();
    const url = pickSampleUrl(video);
    this.url = url;
    this.attached = true;
    mark('sample:load-start', { url, manifestFrames: this.manifest?.frameCount ?? null });

    // 从摄像头切过来时先解除 srcObject，避免两个来源同时挂在一个元素上。
    video.pause();
    video.srcObject = null;
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    video.preload = 'auto';
    video.src = url;
    video.load();

    await new Promise((resolve, reject) => {
      const onLoaded = () => {
        cleanup();
        mark('sample:loaded-metadata', {
          url,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          duration: Number(video.duration?.toFixed(3)),
        });
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error(`样片加载失败: ${url}`));
      };
      const cleanup = () => {
        video.removeEventListener('loadedmetadata', onLoaded);
        video.removeEventListener('error', onError);
      };
      video.addEventListener('loadedmetadata', onLoaded);
      video.addEventListener('error', onError);
    });

    try {
      await video.play();
      mark('sample:playing', { currentTime: Number(video.currentTime.toFixed(3)) });
    } catch (err) {
      mark('sample:play-rejected', { message: err?.message || String(err) });
      // 自动播放被拒时尝试静音再播（本元素始终 muted，通常不会发生）。
      video.muted = true;
      await video.play().catch(() => {});
    }
    return url;
  }

  stop(video, reason = 'switch-or-return') {
    this.attached = false;
    try {
      video.pause();
    } catch {
      /* ignore */
    }
    video.removeAttribute('src');
    video.srcObject = null;
    try {
      video.load(); // 释放解码资源
    } catch {
      /* ignore */
    }
    mark('sample:stopped', { reason, url: this.url });
  }
}
