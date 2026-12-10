/* Plan A optional module: cover motion.
   Requested by plan A before first paint; never requested by plan B. */
(function motion() {
  var raf = window.requestAnimationFrame;
  var t0 = performance.now();
  var frames = 0;
  function tick(now) {
    frames += 1;
    if (now - t0 < 4000) raf(tick);
  }
  raf(tick);
  window.__guideMotion = {
    startedAt: t0,
    frames: function () { return frames; }
  };
})();
