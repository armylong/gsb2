/**
 * ReplaySession —— 回放场景的唯一当前回放在更新。
 *
 * 保证：
 *  1. 全页只有一个 ReplaySession（boot 层守卫 + window.__replaySession）；
 *  2. 同一时刻最多一条 rAF 链：startLoop 幂等，stopLoop 使旧代次回调失效；
 *  3. 隐藏即 pause 冻结逻辑时间并取消 rAF（后台零视觉更新、零积压）；
 *     恢复后按 autoResume 策略决定状态，状态与原因写入周期记录和事件日志；
 *  4. 所有计时误差、跳转钳制、帧间隔、长任务、周期指标都进入 snapshot，
 *     页面诊断面板与真实 Chrome 评测脚本读取同一份数据。
 */
import { PlaybackClock } from './clock.js';
import { sampleAt, formatClock } from '../shared/flight-data.js';

export const STATE = Object.freeze({
  LOADING: 'loading',
  PLAYING: 'playing',
  PAUSED: 'paused',
  BG_PAUSED: 'background-paused',
  ENDED: 'ended',
});

let SESSION_SEQ = 0;

export class ReplaySession {
  constructor({ dataset, renderer, onUiPush }) {
    if (window.__replaySession) {
      throw new Error('ReplaySession 已存在：同一页面只允许一个当前回放');
    }
    window.__replaySession = this;
    this.instanceId = `replay-${++SESSION_SEQ}-${Date.now().toString(36)}`;

    this.dataset = dataset;
    this.renderer = renderer;
    this.onUiPush = onUiPush || (() => {});

    this.clock = new PlaybackClock(dataset.meta.durationSec, 1);
    this.state = STATE.LOADING;
    this.autoResume = false;
    this.intentPlaying = false; // 用户是否期望播放（用于后台恢复策略）

    // rAF 循环控制
    this.rafId = null;
    this._loopGen = 0;
    this._lastFrameTs = null;
    this.fpsEma = 0;
    this._gapRing = [];          // 最近帧间隔（ms），供火花线
    this.gapMaxRecent = 0;
    this.renderMsEma = 0;

    // 计数（评测断言用）
    this.counters = {
      bootCount: 1,
      loopStarts: 0,
      loopStops: 0,
      frameTicks: 0,
      renders: 0,
      renderErrors: 0,
      seeks: 0,
      speedChanges: 0,
      playCalls: 0,
      pauseCalls: 0,
      visibilityEvents: 0,
      hideCount: 0,
      showCount: 0,
      uiPushes: 0,
    };

    this.events = [];
    this.cycles = [];
    this._activeCycle = null;
    this.lastSeek = null;
    this.lastFrameSample = null;
    this.ready = false;

    // 长任务观测（与评测脚本注入的 PerformanceObserver 互为独立证据）
    this.longTasks = [];
    this._po = null;
    try {
      this._po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          const rec = { start: Math.round(e.startTime * 10) / 10, durationMs: Math.round(e.duration * 10) / 10 };
          this.longTasks.push(rec);
          if (this._activeCycle) this._activeCycle.longTasks.push(rec);
        }
      });
      this._po.observe({ entryTypes: ['longtask'] });
    } catch (err) {
      console.warn('[session] LongTask observer unavailable:', err);
    }

    this._onVisibility = this._handleVisibilityChange.bind(this);
    document.addEventListener('visibilitychange', this._onVisibility);
    // 页面卸载时清理，避免任何残留循环
    window.addEventListener('pagehide', this._handlePageHide);

    this._uiTimer = setInterval(() => this._pushUi(), 100);
  }

  /* ---------------- 事件日志 ---------------- */

  log(kind, message, data = null) {
    const rec = {
      seq: this.events.length + 1,
      kind,
      message,
      perfMs: Math.round(performance.now() * 10) / 10,
      wall: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      data,
    };
    this.events.push(rec);
    if (this.events.length > 120) this.events.shift();
    return rec;
  }

  _setState(state, reason = '') {
    this.state = state;
    this.log('state', `状态 → ${state}${reason ? `（${reason}）` : ''}`);
    this._pushUi();
  }

  /* ---------------- 播放控制 ---------------- */

  async initFromQuery() {
    const params = new URLSearchParams(location.search);
    const tParam = params.get('t');
    if (tParam !== null) {
      const t = Number(tParam);
      if (Number.isFinite(t)) this.seekTo(t, 'query');
    }
    // 走到这里数据与渲染器均已就绪：离开 LOADING，随后自动开播
    this.ready = true;
    this.state = STATE.PAUSED;
    this.startPlayback('autoplay');
  }

  startPlayback(source = 'user') {
    if (this.state === STATE.LOADING) return;
    if (this.state === STATE.BG_PAUSED && this._activeCycle?.manualResumeAtPerf == null) {
      this._activeCycle.manualResumeAtPerf = Math.round(performance.now() * 10) / 10;
    }
    this.counters.playCalls++;
    this.intentPlaying = true;
    this.clock.play();
    this._lastFrameTs = null;
    this._gapRing = [];
    this.gapMaxRecent = 0;
    this._setState(STATE.PLAYING, source);
    this.startLoop();
    this._renderOnce();
  }

  pausePlayback(source = 'user') {
    if (this.state === STATE.LOADING) return;
    this.counters.pauseCalls++;
    this.intentPlaying = false;
    this.clock.pause();
    this.stopLoop();
    this._setState(STATE.PAUSED, source);
    this._renderOnce();
  }

  togglePlay() {
    if (this.state === STATE.PLAYING) this.pausePlayback('button');
    else this.startPlayback('button');
  }

  seekTo(requested, source = 'input', { log = true } = {}) {
    const result = this.clock.seek(requested);
    this.counters.seeks++;
    this.lastSeek = { ...result, source, atPerf: Math.round(performance.now() * 10) / 10 };
    if (log) {
      this.log('seek',
        `跳转请求 ${result.requested.toFixed(1)}s → 实际 ${result.actual.toFixed(1)}s` +
        (result.clamped ? '（超出 [0, 1500]s，已钳制到边界）' : ''),
        this.lastSeek);
    }
    // 暂停状态下跳转也要立刻重绘小点
    this._renderOnce();
    this._pushUi();
    return result;
  }

  setSpeed(speed, source = 'select') {
    const v = Number(speed);
    if (![0.5, 1, 2, 4].includes(v)) return;
    this.clock.setSpeed(v);
    this.counters.speedChanges++;
    this.log('speed', `播放速度 → ${v}×（锚点已重置，逻辑时刻不跳变）`, { speed: v });
    this._pushUi();
  }

  setAutoResume(on) {
    this.autoResume = !!on;
    this.log('state', `切回前台自动继续：${this.autoResume ? '开' : '关'}`);
    this._pushUi();
  }

  /* ---------------- rAF 单循环 ---------------- */

  startLoop() {
    if (this.rafId !== null) return; // 幂等：任何时刻只有一条链
    this.counters.loopStarts++;
    this._loopGen += 1;
    const gen = this._loopGen;

    const tick = (ts) => {
      if (gen !== this._loopGen) return; // 已被 stop/新一轮取代
      this.rafId = requestAnimationFrame(tick); // 先续链
      this._onFrame(ts);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stopLoop() {
    this._loopGen += 1; // 让任何已排队但未执行的旧代次回调失效
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
      this.counters.loopStops++;
    }
    this._lastFrameTs = null;
  }

  _onFrame(ts) {
    this.counters.frameTicks++;
    let gap = 0;
    if (this._lastFrameTs != null) {
      gap = ts - this._lastFrameTs;
      this._gapRing.push(Math.round(gap * 10) / 10);
      if (this._gapRing.length > 60) this._gapRing.shift();
      this.gapMaxRecent = Math.max(this.gapMaxRecent * 0.98, gap);
      if (gap > 0) this.fpsEma = this.fpsEma ? this.fpsEma * 0.9 + (1000 / gap) * 0.1 : 1000 / gap;
    }
    this._lastFrameTs = ts;

    const clockResult = this.clock.frame(ts);

    // 周期指标：恢复后首帧延迟与前 2s 帧间隔
    const cycle = this._activeCycle;
    if (cycle && cycle.restoreAtPerf != null) {
      const sinceRestore = ts - cycle.restoreAtPerf;
      cycle.frames++;
      if (cycle.firstFrameAfterRestoreMs == null) {
        cycle.firstFrameAfterRestoreMs = Math.round((ts - cycle.restoreAtPerf) * 10) / 10;
      }
      if (gap > cycle.maxGapMs) cycle.maxGapMs = Math.round(gap * 10) / 10;
      if (sinceRestore <= 2000 && gap > cycle.maxGapFirst2sMs) {
        cycle.maxGapFirst2sMs = Math.round(gap * 10) / 10;
      }
      if (gap > 50) cycle.longGaps.push(Math.round(gap * 10) / 10);
    }

    const t = this.clock.t;
    this.lastFrameSample = sampleAt(this.dataset.samples, t);

    const renderStart = performance.now();
    try {
      this.renderer.render(t);
      this.counters.renders++;
    } catch (err) {
      this.counters.renderErrors++;
      console.error('[session] render error:', err);
    }
    const renderMs = performance.now() - renderStart;
    this.renderMsEma = this.renderMsEma ? this.renderMsEma * 0.95 + renderMs * 0.05 : renderMs;

    if (clockResult.ended || this.clock.t >= this.dataset.meta.durationSec - 1e-6) {
      this.clock.pause(ts);
      this.stopLoop();
      this.intentPlaying = false;
      this._setState(STATE.ENDED, '到达任务终点');
      this.log('state', `回放到达终点 ${formatClock(this.dataset.meta.durationSec)}，可点重播或拖动时间轴`);
      this._renderOnce();
    }
  }

  _renderOnce() {
    if (!this.dataset) return;
    try {
      this.renderer.render(this.clock.t);
      this.counters.renders++;
    } catch (err) {
      this.counters.renderErrors++;
      console.error('[session] renderOnce error:', err);
    }
  }

  /* ---------------- 前后台状态机 ---------------- */

  _handleVisibilityChange() {
    this.counters.visibilityEvents++;
    const now = performance.now();
    if (document.visibilityState === 'hidden') {
      // 已经是后台暂停态则忽略重复事件
      if (this.state === STATE.BG_PAUSED) return;

      // 冻结逻辑时间（若正在播放，先按墙钟结算到隐藏瞬间）
      if (this.state === STATE.PLAYING) this.clock.pause(now);
      const tAtHide = this.clock.t;

      const cycle = {
        index: this.counters.hideCount + 1,
        hiddenAtPerf: Math.round(now * 10) / 10,
        hiddenWall: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        tAtHide: Math.round(tAtHide * 100) / 100,
        hideDurationMs: null,
        restoreAtPerf: null,
        tAtRestore: null,
        manualResumeAtPerf: null,
        autoResumed: false,
        firstFrameAfterRestoreMs: null,
        maxGapMs: 0,
        maxGapFirst2sMs: 0,
        frames: 0,
        longGaps: [],
        longTasks: [],
      };
      this.cycles.push(cycle);
      this._activeCycle = cycle;
      this.counters.hideCount++;

      this.stopLoop(); // 取消 rAF 链：后台零视觉更新
      this._setState(STATE.BG_PAUSED, '标签页进入后台，已冻结时间并停止帧循环');
      this.log('hide',
        `第 ${cycle.index} 次隐藏：逻辑时间冻结在 ${formatClock(tAtHide)}（t=${tAtHide.toFixed(2)}s），rAF 循环已取消`,
        { cycle: cycle.index, tAtHide });
      this._pushUi();
    } else if (document.visibilityState === 'visible') {
      const cycle = this._activeCycle;
      if (!cycle || cycle.restoreAtPerf != null) return; // 没有对应的隐藏周期 / 已处理
      const hideMs = now - cycle.hiddenAtPerf;
      cycle.hideDurationMs = Math.round(hideMs * 10) / 10;
      cycle.restoreAtPerf = Math.round(now * 10) / 10;
      cycle.tAtRestore = Math.round(this.clock.t * 100) / 100;
      this.counters.showCount++;

      this.log('show',
        `第 ${cycle.index} 次恢复可见：后台停留 ${hideMs.toFixed(0)}ms；逻辑时间仍为 ${formatClock(this.clock.t)}，` +
        `没有补算后台时长、没有积压帧`,
        { cycle: cycle.index, hideDurationMs: cycle.hideDurationMs, tAtRestore: cycle.tAtRestore });

      // 恢复策略：默认保持「后台暂停」，由主持人手动继续；勾选后且隐藏前在播放才自动续播
      if (this.autoResume && this.intentPlaying) {
        this.clock.play(now);
        this._lastFrameTs = null;
        this._gapRing = [];
        this.gapMaxRecent = 0;
        cycle.autoResumed = true;
        this._setState(STATE.PLAYING, `第 ${cycle.index} 周期自动恢复`);
        this.startLoop();
      } else {
        this._setState(STATE.BG_PAUSED, '已回到前台：时间保持暂停，可点播放或开启自动继续');
      }
      this._pushUi();
    }
  }

  /** 主持人在后台暂停后手动点播放：补齐周期的人工恢复时刻 */
  noteManualResume() {
    if (this._activeCycle && this._activeCycle.manualResumeAtPerf == null) {
      this._activeCycle.manualResumeAtPerf = Math.round(performance.now() * 10) / 10;
    }
  }

  _handlePageHide = () => {
    this.stopLoop();
    try { this._po?.disconnect(); } catch { /* noop */ }
    clearInterval(this._uiTimer);
    document.removeEventListener('visibilitychange', this._onVisibility);
    window.removeEventListener('pagehide', this._handlePageHide);
  };

  /* ---------------- UI 推送（10Hz，避免高频 DOM 布局） ---------------- */

  _pushUi() {
    this.counters.uiPushes++;
    try {
      this.onUiPush(this);
    } catch (err) {
      console.error('[session] ui push error:', err);
    }
  }

  /* ---------------- 评测/诊断快照 ---------------- */

  snapshot() {
    const c = this.counters;
    return {
      instanceId: this.instanceId,
      ready: this.ready,
      state: this.state,
      visibility: document.visibilityState,
      t: Math.round(this.clock.t * 1000) / 1000,
      duration: this.clock.duration,
      speed: this.clock.speed,
      playing: this.clock.playing,
      autoResume: this.autoResume,
      intentPlaying: this.intentPlaying,
      driftMs: Math.round(this.clock.driftMs * 10) / 10,
      naiveT: Math.round(this.clock.naiveT * 1000) / 1000,
      fps: Math.round(this.fpsEma * 10) / 10,
      gapMaxRecent: Math.round(this.gapMaxRecent * 10) / 10,
      renderMsEma: Math.round(this.renderMsEma * 100) / 100,
      activeLoop: this.rafId !== null ? 1 : 0,
      assetLoaded: this.renderer?.assetLoaded ?? false,
      assetError: this.renderer?.assetError || null,
      counters: { ...c },
      lastSeek: this.lastSeek,
      recentGaps: this._gapRing.slice(-60),
      longTasks: this.longTasks.slice(-30),
      cycles: this.cycles.map((c0) => ({ ...c0, longTasks: [...c0.longTasks] })),
      events: this.events.slice(-60),
      datasetMeta: { ...this.dataset.meta },
    };
  }
}
