// 故障说明抽屉外壳（两个变体共享）。
// 单例控制器：整个页面只构造一次，关闭/重开只切换 data-open 与内容缓存，
// 滚动策略的监听器只 bind 一次，重复开合不会叠加监听或任务。
// 文稿 HTML 由注入的 loadDoc(docId) 提供：
//   优化版 -> 动态 import 独立 chunk；基线版 -> 同步返回已打进主包的文稿。

const OPEN_TRANSITION_MS = 280;

export class DrawerShell {
  constructor({ loadDoc, strategy }) {
    this.loadDoc = loadDoc;
    this.strategy = strategy;

    this.root = document.getElementById('drawer');
    this.scrollEl = document.getElementById('drawer-scroll');
    this.bodyEl = document.getElementById('drawer-body');
    this.backdrop = document.getElementById('drawer-backdrop');
    this.titleEl = document.getElementById('drawer-title');
    this.closeBtn = document.getElementById('drawer-close');
    this.topBar = document.getElementById('drawer-progress-bar');
    this.tabButtons = Array.from(this.root.querySelectorAll('.drawer__doc-tab'));

    this._cache = new Map(); // docId -> { title, html }
    this._inflight = new Map(); // docId -> Promise
    this._closeTimer = 0;

    // 状态与计数（证据脚本据此断言“重复打开不叠加任务”）
    // 注意：状态字段用 isOpen，避免与 open() 方法同名而覆盖原型方法
    this.isOpen = false;
    this.docId = null;
    this.openCount = 0;
    this.closeCount = 0;
    this.showCount = 0;
    this.chromeBindings = 0;

    this._bindChrome();
    this.strategyApi = this.strategy.bind(
      this.scrollEl,
      () => this.bodyEl.querySelectorAll('.doc-section'),
      this.topBar
    );
  }

  _bindChrome() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', () => this.close());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) this.close();
    });
    this.tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => this.open(btn.dataset.doc));
    });
    // 短稿正文里的“跳转到长图文”链接（事件委托，正文每次替换也不重复绑定）
    this.bodyEl.addEventListener('click', (e) => {
      const goto = e.target.closest ? e.target.closest('[data-goto-long]') : null;
      if (goto) {
        e.preventDefault();
        this.open('long');
      }
    });
    this.chromeBindings += 1; // chrome 绑定只在构造时发生一次
  }

  _syncHash(docId) {
    try {
      const desired = `#fault=${docId}`;
      if (location.hash !== desired) history.replaceState(null, '', desired);
    } catch {
      /* file:// 或特殊环境下忽略 */
    }
  }

  async open(docId) {
    this.openCount += 1;
    this.isOpen = true;
    clearTimeout(this._closeTimer);

    this.root.dataset.open = 'true';
    this.root.setAttribute('aria-hidden', 'false');
    this.backdrop.hidden = false;
    requestAnimationFrame(() => this.backdrop.classList.add('is-visible'));
    this.tabButtons.forEach((b) => b.classList.toggle('is-active', b.dataset.doc === docId));
    this._syncHash(docId);

    await this.showDoc(docId);
    return this.getState();
  }

  close() {
    if (!this.isOpen) return this.getState();
    this.closeCount += 1;
    this.isOpen = false;
    this.root.dataset.open = 'false';
    this.root.setAttribute('aria-hidden', 'true');
    this.backdrop.classList.remove('is-visible');
    clearTimeout(this._closeTimer);
    this._closeTimer = setTimeout(() => {
      if (!this.isOpen) this.backdrop.hidden = true;
    }, OPEN_TRANSITION_MS + 20);
    return this.getState();
  }

  async showDoc(docId) {
    this.showCount += 1;
    this.docId = docId;
    this.tabButtons.forEach((b) => b.classList.toggle('is-active', b.dataset.doc === docId));

    let doc = this._cache.get(docId);
    if (!doc) {
      if (this._inflight.has(docId)) {
        doc = await this._inflight.get(docId);
      } else {
        this.bodyEl.innerHTML =
          '<div class="drawer__loading" role="status">正在加载故障稿资源…</div>';
        const task = Promise.resolve()
          .then(() => this.loadDoc(docId))
          .then((mod) => {
            const d = mod && mod.default ? mod.default : mod;
            if (!d || typeof d.html !== 'string') throw new Error(`故障稿 ${docId} 内容无效`);
            const payload = { title: d.docTitle || d.title || '故障说明', html: d.html };
            this._cache.set(docId, payload);
            this._inflight.delete(docId);
            return payload;
          })
          .catch((err) => {
            this._inflight.delete(docId);
            this.bodyEl.innerHTML =
              '<div class="drawer__loading">故障稿加载失败，请检查构建产物。</div>';
            throw err;
          });
        this._inflight.set(docId, task);
        doc = await task;
      }
    }

    // 快速切换文稿时，只允许最后一次请求落地
    if (this.docId !== docId || !this.isOpen) return doc;

    this.titleEl.textContent = doc.title;
    this.bodyEl.innerHTML = doc.html;
    this.scrollEl.scrollTop = 0;
    // 同一任务内同步计算一次进度/显现，避免首帧条满或章节半透明闪烁
    this.strategyApi.update();
    return doc;
  }

  getState() {
    return {
      open: this.isOpen,
      docId: this.docId,
      openCount: this.openCount,
      closeCount: this.closeCount,
      showCount: this.showCount,
      chromeBindings: this.chromeBindings,
      cachedDocs: Array.from(this._cache.keys()),
      inflight: Array.from(this._inflight.keys()),
      scrollTop: this.scrollEl.scrollTop,
      scrollHeight: this.scrollEl.scrollHeight,
      clientHeight: this.scrollEl.clientHeight,
      sectionCount: this.bodyEl.querySelectorAll('.doc-section').length,
      strategy: this.strategy.kind,
      strategyStats: { ...this.strategy.stats },
    };
  }
}
