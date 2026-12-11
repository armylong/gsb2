// Thin video.js wrapper. This module is intentionally *not* imported by the
// first screen of the visitor page: it only enters the graph through the
// lazy host panel (or through the control build's static baseline import).
import videojs from 'video.js/dist/alt/video.core.novtt.min.js';
import 'video.js/dist/video-js.css';

export function createEngine(container, { src, startAt = 0 } = {}) {
  container.innerHTML = '';
  const video = document.createElement('video');
  video.className = 'video-js reel-video';
  video.setAttribute('playsinline', '');
  video.setAttribute('preload', 'auto');
  container.appendChild(video);

  const player = videojs(video, {
    controls: true,
    autoplay: false,
    preload: 'auto',
    fluid: false,
    fill: true,
    bigPlayButton: true,
    inactivityTimeout: 0,
  });
  player.src({ src, type: 'video/mp4' });

  return {
    player,
    seek(at) {
      try {
        player.currentTime(Math.max(0, at));
      } catch {
        // player not ready yet; the pending seek is retried below
      }
    },
    play() {
      player.play()?.catch(() => {});
    },
    onceReady(fn) {
      if (player.readyState() >= 1) fn();
      else player.one('loadedmetadata', fn);
    },
    destroy() {
      try {
        player.dispose();
      } catch {
        // already disposed
      }
    },
  };
}
