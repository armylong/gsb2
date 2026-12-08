/**
 * PlaybackClock —— 回放逻辑时钟。
 *
 * 关键设计（对应「切后台不能积一长串更新」）：
 *  - 逻辑时间 t 永远由「锚点 + performance.now() 墙钟差 × 倍速」绝对计算，
 *    不逐帧累加 dt。标签页隐藏时会话直接 pause() 冻结 t 并取消 rAF，
 *    后台停留多久都不会在恢复时补算、不会产生积压帧。
 *  - 另维护一个 naiveT：模拟「每帧把 rAF 间隔累加起来」的朴素时钟，
 *    两者差值 driftMs 就是可见的计时误差（事件到 vsync 的对齐、调度抖动等）。
 *  - seek / 改速 / 播放 / 恢复都会重设锚点与 naive 基准，保证不跳变。
 */

export class PlaybackClock {
  constructor(durationSec, speed = 1) {
    this.duration = durationSec;
    this.speed = speed;
    this.t = 0;
    this.playing = false;
    this.ended = false;

    this._anchorPerf = 0; // 锚点对应的 performance.now()
    this._anchorT = 0;    // 锚点时刻的逻辑时间
    this._naiveT = 0;     // 朴素逐帧累加时钟（数据秒）
    this._naiveLastTs = null;

    /** 最近一次绝对时钟与朴素时钟的差（毫秒，正=绝对时钟更靠前） */
    this.driftMs = 0;
  }

  get naiveT() {
    return this._naiveT;
  }

  /** 按当前墙钟把绝对时钟同步到 now（rAF 时间戳与 performance.now 同源） */
  _syncAbsolute(now) {
    if (!this.playing) return;
    let next = this._anchorT + ((now - this._anchorPerf) / 1000) * this.speed;
    if (next >= this.duration) {
      next = this.duration;
      this.ended = true;
    }
    this.t = next;
  }

  /** 开始 / 恢复播放：以当前 t 为新锚点 */
  play(now = performance.now()) {
    if (this.playing) return;
    if (this.t >= this.duration) {
      this.t = 0;
      this.ended = false;
    }
    this._anchorPerf = now;
    this._anchorT = this.t;
    this._naiveT = this.t;
    this._naiveLastTs = null;
    this.driftMs = 0;
    this.playing = true;
  }

  /** 暂停：先把 t 冻结到调用时刻 */
  pause(now = performance.now()) {
    this._syncAbsolute(now);
    this.playing = false;
    this._naiveLastTs = null;
    return this.t;
  }

  /**
   * 跳到指定时刻。返回请求值 / 实际值 / 是否钳制 —— 跳转误差对 UI 与评测可见。
   */
  seek(requested) {
    const req = Number(requested);
    const actual = Math.max(0, Math.min(this.duration, Number.isFinite(req) ? req : 0));
    const clamped = Math.abs(actual - req) > 1e-9;
    this.t = actual;
    this.ended = actual >= this.duration;
    // 锚点平移到新位置；播放中下一帧即从这里继续
    this._anchorT = actual;
    this._anchorPerf = performance.now();
    this._naiveT = actual;
    this._naiveLastTs = null;
    this.driftMs = 0;
    return { requested: req, actual, clamped };
  }

  /** 改变倍速：先按旧速度结算到当前时刻，再换锚点，避免改速瞬间跳变 */
  setSpeed(speed, now = performance.now()) {
    this._syncAbsolute(now);
    this.speed = speed;
    this._anchorT = this.t;
    this._anchorPerf = now;
    this._naiveT = this.t;
    this._naiveLastTs = null;
    this.driftMs = 0;
  }

  /**
   * 每个 rAF 回调调用一次，ts 为 rAF 时间戳。
   * 推进绝对时钟，同时累计朴素时钟并计算误差。
   */
  frame(ts) {
    if (!this.playing) return { ended: this.ended };
    this._syncAbsolute(ts);

    if (this._naiveLastTs == null) {
      this._naiveLastTs = ts;
    } else {
      const dtMs = ts - this._naiveLastTs;
      this._naiveLastTs = ts;
      // 朴素实现通常直接累加真实帧间隔；这里不做任何钳制，
      // 以便和绝对锚点时钟的差异被如实观测。
      this._naiveT += (dtMs / 1000) * this.speed;
    }
    this.driftMs = (this.t - this._naiveT) * 1000;
    return { ended: this.ended, driftMs: this.driftMs };
  }
}
