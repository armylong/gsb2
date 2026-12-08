// <photo-card>：单张照片卡。
// 关键约束：
// 1. 骨架与 --ar 宽高比在任何请求发生前就渲染，图片成败都不引起布局位移；
// 2. 懒/急加载都不使用原生 loading 属性，由调用方显式 startLoad()，便于精确统计“取了没显示”；
// 3. 失败可重试；renderToken（换批次/换视图递增）+ loadSeq（同卡重试递增）双校验，
//    过期的 onload/onerror 一律丢弃，旧批次失败结果不可能覆盖当前卡片。
import { emit } from './debug.js';
import { getRenderToken } from './store.js';

let cardSeq = 0;

class PhotoCard extends HTMLElement {
  constructor() {
    super();
    this.seq = ++cardSeq;
    this._token = -1;
    this._photo = null;
    this._mode = 'lazy';
    this._loadSeq = 0;
    this._started = false;
    this._displayed = false;
    this._state = 'idle'; // idle | loading | loaded | error
    this._displayIO = null;
  }

  setup(photo, token, mode) {
    this._token = token;
    this._photo = photo;
    this._mode = mode;
    // 自定义元素本身没有自带类名，显式加上以命中 .photo-card 样式
    this.className = 'photo-card';
    this.dataset.photoId = photo.id;
    this.dataset.batchId = photo.batchId;
    this.innerHTML = `
      <div class="ph" style="--ar:${photo.width} / ${photo.height}">
        <div class="skeleton"></div>
        <img alt="" draggable="false" />
        <div class="error-overlay" hidden>
          <span class="msg">图片加载失败</span>
          <button type="button" class="retry">重试</button>
        </div>
      </div>
      <div class="meta"><span>#${String(photo.idx).padStart(2, '0')}</span><span>${photo.orientation} ${photo.width}×${photo.height}</span></div>
    `;
    this._imgEl = this.querySelector('img');
    this._overlayEl = this.querySelector('.error-overlay');
    this._msgEl = this.querySelector('.msg');
    this.querySelector('.retry').addEventListener('click', () => this.retry());

    // 独立的“真实进入视口”观察器（无 rootMargin 外扩），用于区分预取与实际显示
    this._displayIO = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !this._displayed) {
            this._displayed = true;
            emit('card:displayed', { id: this._photo.id, seq: this.seq });
            this._displayIO.disconnect();
          }
        }
      },
      { threshold: 0.01 },
    );
    this._displayIO.observe(this);

    if (mode === 'eager') this.startLoad();
  }

  connectedCallback() {
    if (this._displayIO) this._displayIO.observe(this);
  }

  disconnectedCallback() {
    if (this._displayIO) this._displayIO.disconnect();
  }

  get photoState() {
    return {
      id: this._photo?.id,
      seq: this.seq,
      state: this._state,
      started: this._started,
      displayed: this._displayed,
      mode: this._mode,
      token: this._token,
    };
  }

  // 懒加载器在卡片进入预取范围时调用；重复调用幂等
  startLoad() {
    if (this._started || !this._photo) return;
    this._started = true;
    const seq = ++this._loadSeq;
    this._state = 'loading';
    this._overlayEl.hidden = true;
    emit('card:loadstart', { id: this._photo.id, seq: this.seq, loadSeq: seq, mode: this._mode });

    const img = this._imgEl;
    img.onload = () => this._settle(true, seq);
    img.onerror = () => this._settle(false, seq);
    // 重试加查询串绕过缓存；分类器按路径前缀识别，不受查询串影响
    img.src = seq > 1 ? `${this._photo.src}?r=${seq}` : this._photo.src;
  }

  retry() {
    if (this._state !== 'error') return;
    if (getRenderToken() !== this._token) {
      // 卡片已属于过期视图（理论上元素已移除），绝不操作 DOM
      emit('stale:drop', { id: this._photo?.id, seq: this.seq, at: 'retry' });
      return;
    }
    this._started = true;
    const seq = ++this._loadSeq;
    this._state = 'loading';
    this._overlayEl.hidden = true;
    emit('card:retry', { id: this._photo.id, seq: this.seq, loadSeq: seq });
    const img = this._imgEl;
    img.onload = () => this._settle(true, seq);
    img.onerror = () => this._settle(false, seq);
    img.src = `${this._photo.src}?r=${seq}`;
  }

  _settle(ok, loadSeq) {
    // 第一道闸：同卡重试后，旧请求的回调作废
    if (loadSeq !== this._loadSeq) {
      emit('stale:drop', { id: this._photo?.id, seq: this.seq, at: 'loadSeq', loadSeq });
      return;
    }
    // 第二道闸：批次/视图已切换，旧结果不允许触碰当前界面
    if (getRenderToken() !== this._token) {
      emit('stale:drop', { id: this._photo?.id, seq: this.seq, at: 'token', loadSeq });
      return;
    }
    if (ok) {
      this._state = 'loaded';
      this._imgEl.classList.add('is-loaded');
      this._overlayEl.hidden = true;
      emit('card:loaded', { id: this._photo.id, seq: this.seq, loadSeq });
    } else {
      this._state = 'error';
      this._msgEl.textContent = this._photo.kind === 'missing' ? '缺图（404）' : '暂时失败，可重试';
      this._overlayEl.hidden = false;
      emit('card:error', { id: this._photo.id, seq: this.seq, loadSeq, kind: this._photo.kind });
    }
  }
}

if (!customElements.get('photo-card')) {
  customElements.define('photo-card', PhotoCard);
}

export function createPhotoCard(photo, token, mode) {
  const el = document.createElement('photo-card');
  el.setup(photo, token, mode);
  return el;
}
