// 台前提词滚动引擎：
// - 段落以 id 为 key 做最小化 DOM  reconcile（改稿只更新文本节点，不重建、不重置滚动）
// - 滚动位置只由一个 rAF 循环按当前 speed(px/s) 推进；速度变化只改标量，位置连续
// - 切段时把目标段首行平滑对齐到读词线，并产出“收到切段 -> 可见”的时序记录

const MARKER_RE = /连打标记#(\d+)/;

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export class Prompter {
  constructor({ scroller, track, guide, telemetry }) {
    this.scroller = scroller;
    this.track = track;
    this.guide = guide;
    this.telemetry = telemetry;

    this.cueEls = new Map(); // id -> section.cue
    this.activeId = null;
    this.speed = 88;
    this.playing = true;

    this.rafId = 0;
    this.lastFrameNow = 0;
    this.lastSampleNow = 0;
    this.lastSampleTop = 0;

    this.align = null; // { id, recvPerf, recvAt, startTop, targetTop, startPerf, duration, cut }

    this.onAtEnd = null;

    this._observeTextMutations();
    this._frame = this._frame.bind(this);
    this.rafId = requestAnimationFrame(this._frame);
  }

  /* ---------------- 文档渲染（keyed，保滚动） ---------------- */

  renderDoc(doc) {
    const desired = doc.paragraphs || [];
    const desiredIds = desired.map((p) => p.id);
    const currentIds = [...this.track.children].map((el) => el.dataset.id);
    const orderChanged =
      currentIds.length !== desiredIds.length ||
      desiredIds.some((id, i) => currentIds[i] !== id);

    const used = new Set();

    for (const p of desired) {
      used.add(p.id);
      let el = this.cueEls.get(p.id);
      if (!el) {
        el = this._createCue(p);
        this.cueEls.set(p.id, el);
        this.track.appendChild(el);
      }
      const textEl = el.querySelector('.cue-text');
      if (textEl.textContent !== p.text) {
        // 只更新文本，不触碰节点与滚动位置；MutationObserver 会记录轨迹
        textEl.textContent = p.text;
      }
      const indexEl = el.querySelector('.cue-index');
      const ordinal = desiredIds.indexOf(p.id) + 1;
      indexEl.textContent = `第 ${String(ordinal).padStart(2, '0')} 段`;
      el.dataset.ordinal = String(ordinal);
    }

    // 删除服务端已不存在的段
    for (const [id, el] of [...this.cueEls.entries()]) {
      if (!used.has(id)) {
        el.remove();
        this.cueEls.delete(id);
      }
    }

    // 顺序变化时才重排（appendChild 移动既有节点）；纯改文字不触发
    if (orderChanged) {
      for (const id of desiredIds) {
        const el = this.cueEls.get(id);
        if (el && this.track.lastElementChild !== el) this.track.appendChild(el);
      }
    }

    if (this.activeId && !this.cueEls.has(this.activeId)) {
      this.activeId = desiredIds[0] || null;
    }
    this._syncActiveClasses();
  }

  _createCue(p) {
    const el = document.createElement('section');
    el.className = 'cue';
    el.dataset.id = p.id;
    el.dataset.active = 'false';

    const index = document.createElement('span');
    index.className = 'cue-index';
    index.textContent = '第 -- 段';

    const text = document.createElement('p');
    text.className = 'cue-text';
    text.textContent = p.text;

    el.append(index, text);
    return el;
  }

  _syncActiveClasses() {
    for (const [id, el] of this.cueEls) {
      el.dataset.active = id === this.activeId ? 'true' : 'false';
    }
  }

  setActive(id, { flash = false } = {}) {
    if (this.activeId !== id) this.activeId = id;
    this._syncActiveClasses();
    if (flash) this._flash(id);
  }

  _flash(id) {
    const el = this.cueEls.get(id);
    if (!el) return;
    el.classList.remove('cue-cut-flash');
    // 强制 reflow 以重启动画
    void el.offsetWidth;
    el.classList.add('cue-cut-flash');
  }

  /* ---------------- 速度 / 播放开关 ---------------- */

  setSpeed(v) {
    const n = Number(v);
    this.speed = Number.isFinite(n) ? Math.max(0, Math.min(260, Math.round(n))) : 88;
    this.telemetry.recordSpeed(this.speed, this.scroller.scrollTop);
  }

  setPlaying(playing) {
    this.playing = !!playing;
  }

  /* ---------------- 切段对齐与可见时序 ---------------- */

  // 立即对齐（首屏冷渲染 / 新页面恢复快照），无动画
  alignInstant(id) {
    const el = this.cueEls.get(id);
    if (!el) return;
    this.align = null;
    this.activeId = id;
    this._syncActiveClasses();
    const target = this._computeAlignTarget(el);
    this.scroller.scrollTop = target;
  }

  // 切段：高亮 + 闪光 + 平滑对齐；返回时序记录（同时写入 telemetry.cuts）
  cueTo(id, meta = {}) {
    const el = this.cueEls.get(id);
    if (!el) return null;
    this.activeId = id;
    this._syncActiveClasses();
    this._flash(id);

    const recvPerf = typeof meta.recvAt === 'number' ? meta.recvAt : performance.now();
    const cut = {
      id,
      rev: meta.rev ?? null,
      reason: meta.reason || 'update',
      recvAt: Math.round(this.telemetry.now()),
      recvPerf,
      applyAt: performance.now(),
      paintedAt: null,
      visibleAt: null,
      paintLatencyMs: null,
      visibleLatencyMs: null,
      alignMs: null,
    };
    this.telemetry.cuts.push(cut);

    // 双 rAF：确保携带新 active 类的一帧已经上屏
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        cut.paintedAt = performance.now();
        cut.paintLatencyMs = Math.round((cut.paintedAt - recvPerf) * 100) / 100;
      });
    });

    const targetTop = this._computeAlignTarget(el);
    const startTop = this.scroller.scrollTop;
    const distance = targetTop - startTop;

    if (Math.abs(distance) < 4) {
      this._completeCut(cut, recvPerf, 0);
      return cut;
    }

    this.align = {
      id,
      cut,
      startTop,
      targetTop,
      startPerf: performance.now(),
      duration: 260,
    };
    return cut;
  }

  _computeAlignTarget(cueEl) {
    // 以该段正文首行（.cue-text）对齐读词线
    const anchor = cueEl.querySelector('.cue-text') || cueEl;
    const guideTop = this.guide.getBoundingClientRect().top;
    const anchorTop = anchor.getBoundingClientRect().top;
    const err = anchorTop - guideTop; // 需要的滚动增量
    const maxScroll = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
    return Math.min(maxScroll, Math.max(0, this.scroller.scrollTop + err));
  }

  _completeCut(cut, recvPerf, alignMs) {
    cut.visibleAt = performance.now();
    cut.alignMs = Math.round(alignMs * 100) / 100;
    cut.visibleLatencyMs = Math.round((cut.visibleAt - recvPerf) * 100) / 100;
    this.align = null;
  }

  /* ---------------- 文本变化轨迹（闪回检测） ---------------- */

  _observeTextMutations() {
    const observer = new MutationObserver(() => {
      const id = this.activeId;
      const el = id && this.cueEls.get(id);
      if (!el) return;
      const text = el.querySelector('.cue-text')?.textContent ?? '';
      const m = text.match(MARKER_RE);
      this.telemetry.recordTextTrace(m ? Number(m[1]) : null, text.length);
    });
    observer.observe(this.track, { subtree: true, childList: true, characterData: true });
    this._textObserver = observer;
  }

  /* ---------------- 主循环：唯一的滚动写入口 ---------------- */

  _frame(now) {
    this.rafId = requestAnimationFrame(this._frame);
    if (!this.lastFrameNow) this.lastFrameNow = now;
    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameNow) / 1000));
    this.lastFrameNow = now;

    if (this.align) {
      const a = this.align;
      const t = Math.min(1, (now - a.startPerf) / a.duration);
      const eased = easeInOutCubic(t);
      this.scroller.scrollTop = a.startTop + (a.targetTop - a.startTop) * eased;
      if (t >= 1) {
        this.scroller.scrollTop = a.targetTop;
        const alignMs = now - a.startPerf;
        this._completeCut(a.cut, a.cut.recvPerf, alignMs);
      }
    } else if (this.playing && this.speed > 0) {
      const maxScroll = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
      const next = this.scroller.scrollTop + this.speed * dt;
      if (next >= maxScroll) {
        this.scroller.scrollTop = maxScroll;
        if (this.playing) {
          this.playing = false;
          this.onAtEnd?.();
        }
      } else {
        this.scroller.scrollTop = next;
      }
    }

    // 10Hz 速度采样：用真实位移反算瞬时速度，供验收核对“速度变化位置可见”
    if (!this.lastSampleNow) {
      this.lastSampleNow = now;
      this.lastSampleTop = this.scroller.scrollTop;
    } else if (now - this.lastSampleNow >= 100) {
      const dtSample = (now - this.lastSampleNow) / 1000;
      const v = (this.scroller.scrollTop - this.lastSampleTop) / dtSample;
      this.telemetry.recordScrollSample(this.scroller.scrollTop, v);
      this.lastSampleNow = now;
      this.lastSampleTop = this.scroller.scrollTop;
    }
  }

  destroy() {
    cancelAnimationFrame(this.rafId);
    this._textObserver?.disconnect();
  }
}
