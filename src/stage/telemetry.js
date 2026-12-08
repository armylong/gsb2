// 台前侧遥测：全部挂在 window.__stageTelemetry 上供真实 Chrome 验收脚本读取。
// 只记录行为与时序，不参与渲染决策。

export function createStageTelemetry() {
  const t0 = performance.now();

  const telemetry = {
    pageLoadWall: Date.now(),
    origin: window.location.origin + window.location.pathname,
    initialRenderAt: null, // 本地默认稿首次渲染完成（performance.now）
    firstSource: 'bundled-default',

    // 相对遥测起点的毫秒时间戳
    now() {
      return performance.now() - t0;
    },

    connStatus: 'init',
    connEvents: [], // { status, at }

    applied: [], // 每次应用的权威状态 { rev, currentId, speed, marker?, at }
    cuts: [], // 切段时序 { id, rev, recvAt, applyAt, paintedAt, visibleAt, visibleLatencyMs, paintLatencyMs }
    speedEvents: [], // 速度变更 { at, speed, scrollTop }
    scrollSamples: [], // rAF 速度采样 { t, top, v }
    textTrace: [], // 当前段文本变化轨迹 { t, marker, len }
    resources: [], // 资源加载审计（由 main 从 PerformanceObserver 补）

    markInitialRender() {
      this.initialRenderAt = performance.now() - t0;
    },

    recordConn(status) {
      this.connStatus = status;
      this.connEvents.push({ status, at: Math.round(performance.now() - t0) });
    },

    recordApplied(state, meta = {}) {
      const text = state.paragraphs?.find((p) => p.id === state.currentId)?.text ?? '';
      const markerMatch = text.match(/连打标记#(\d+)/);
      this.applied.push({
        rev: state.revision,
        currentId: state.currentId,
        speed: state.speed,
        playing: state.playing,
        marker: markerMatch ? Number(markerMatch[1]) : null,
        source: meta.source || 'server',
        at: Math.round(performance.now() - t0),
      });
    },

    recordSpeed(speed, scrollTop) {
      this.speedEvents.push({
        at: Math.round(performance.now() - t0),
        speed,
        scrollTop: Math.round(scrollTop),
      });
    },

    recordScrollSample(top, v) {
      if (this.scrollSamples.length >= 6000) this.scrollSamples.shift();
      this.scrollSamples.push({ t: Math.round(performance.now() - t0), top: Math.round(top), v: Math.round(v * 10) / 10 });
    },

    recordTextTrace(marker, len) {
      this.textTrace.push({ t: Math.round(performance.now() - t0), marker, len });
    },

    dump() {
      return {
        initialRenderAt: this.initialRenderAt,
        firstSource: this.firstSource,
        connStatus: this.connStatus,
        connEvents: this.connEvents,
        applied: this.applied,
        cuts: this.cuts,
        speedEvents: this.speedEvents,
        scrollSamples: this.scrollSamples.slice(-1200),
        textTrace: this.textTrace,
        resources: this.resources,
        userAgent: navigator.userAgent,
      };
    },
  };

  return telemetry;
}
