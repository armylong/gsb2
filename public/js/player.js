// Player module: loaded only after the visitor opens a short.
// Owns the <video> element, transport controls, seek position and a
// requestAnimationFrame tick that other modules use for time-accurate captions.

export function createPlayer({ video, probe }) {
  const tickListeners = new Set();
  const stateListeners = new Set();
  let ready = false;
  let disposed = false;
  let rafId = 0;
  const state = { ready, paused: true, time: 0, duration: 0, buffered: 0 };

  const notify = () => {
    for (const fn of stateListeners) fn({ ...state });
  };

  const tick = () => {
    if (disposed) return;
    state.time = video.currentTime;
    state.paused = video.paused;
    state.duration = Number.isFinite(video.duration) ? video.duration : state.duration;
    try {
      if (video.buffered.length) state.buffered = video.buffered.end(video.buffered.length - 1);
    } catch {
      state.buffered = 0;
    }
    for (const fn of tickListeners) fn({ ...state });
    rafId = requestAnimationFrame(tick);
  };

  const on = (target, name, fn) => {
    target.addEventListener(name, fn);
    return () => target.removeEventListener(name, fn);
  };

  const cleanups = [
    on(video, 'loadedmetadata', () => {
      state.duration = video.duration;
      state.time = video.currentTime;
      probe.push('media.meta', {
        duration: round(video.duration),
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
      });
      notify();
    }),
    on(video, 'durationchange', () => {
      state.duration = Number.isFinite(video.duration) ? video.duration : state.duration;
      notify();
    }),
    on(video, 'play', () => {
      probe.push('player.play', { videoTime: round(video.currentTime) });
      state.paused = false;
      notify();
    }),
    on(video, 'pause', () => {
      probe.push('player.pause', { videoTime: round(video.currentTime) });
      state.paused = true;
      notify();
    }),
    on(video, 'seeking', () => {
      probe.push('player.seeking', { videoTime: round(video.currentTime) });
    }),
    on(video, 'seeked', () => {
      probe.push('player.seeked', { videoTime: round(video.currentTime) });
      notify();
    }),
    on(video, 'timeupdate', () => {
      state.time = video.currentTime;
      notify();
    }),
    on(video, 'waiting', () => probe.push('media.waiting', { videoTime: round(video.currentTime) })),
    on(video, 'playing', () => probe.push('media.playing', { videoTime: round(video.currentTime) })),
    on(video, 'ended', () => probe.push('player.ended', { videoTime: round(video.currentTime) })),
    on(video, 'error', () => {
      const err = video.error;
      probe.push('media.error', { code: err ? err.code : null, message: err ? err.message : 'unknown' });
      notify();
    }),
  ];

  async function load(src) {
    probe.push('media.request', { src });
    video.preload = 'metadata';
    video.src = src;
    video.load();
    if (video.readyState >= 1) {
      state.duration = video.duration;
      ready = true;
      state.ready = true;
      notify();
      return { duration: video.duration };
    }
    await new Promise((resolve, reject) => {
      const done = () => {
        video.removeEventListener('loadedmetadata', done);
        video.removeEventListener('error', fail);
        resolve();
      };
      const fail = () => {
        video.removeEventListener('loadedmetadata', done);
        video.removeEventListener('error', fail);
        reject(new Error('media failed to load'));
      };
      if (video.readyState >= 1) {
        done();
        return;
      }
      video.addEventListener('loadedmetadata', done, { once: true });
      video.addEventListener('error', fail, { once: true });
    });
    ready = true;
    state.ready = true;
    state.duration = video.duration;
    notify();
    return { duration: video.duration };
  }

  function play() {
    const p = video.play();
    if (p && typeof p.then === 'function') {
      p.catch((err) => probe.push('player.playRejected', { name: err.name, message: err.message }));
    }
    probe.push('player.play.request', { videoTime: round(video.currentTime) });
  }

  function pause() {
    video.pause();
  }

  function seek(seconds) {
    if (!Number.isFinite(video.duration)) return;
    const t = Math.max(0, Math.min(seconds, Math.max(0, video.duration - 0.05)));
    probe.push('player.seek.request', { from: round(video.currentTime), to: round(t) });
    video.currentTime = t;
    state.time = t;
    notify();
  }

  const get = () => ({ ...state, ready });

  rafId = requestAnimationFrame(tick);

  function dispose() {
    disposed = true;
    cancelAnimationFrame(rafId);
    for (const fn of cleanups) fn();
    tickListeners.clear();
    stateListeners.clear();
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  return {
    load,
    play,
    pause,
    seek,
    get,
    onTick(fn) {
      tickListeners.add(fn);
      return () => tickListeners.delete(fn);
    },
    onState(fn) {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    dispose,
  };
}

function round(n) {
  return Math.round(n * 100) / 100;
}
