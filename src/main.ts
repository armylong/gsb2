import './styles.css';
import type { EngineStatus } from './lib/types';
import type { Manifest, Strike, VersionKey, WorkOrder } from './lib/types';
import { ReviewEngine } from './lib/engine';
import { classifyPosition, formatClock } from './lib/timeline';
import { loadState, saveState, type PersistedState, type ReviewMark } from './lib/persistence';

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector(sel);
  if (!el) throw new Error(`缺少元素 ${sel}`);
  return el as T;
};

interface AppState {
  manifest: Manifest;
  workOrderId: string;
  version: VersionKey;
  jobTime: number;
  selectedStrikeId: number | null;
  marks: Record<string, ReviewMark>;
}

class ReviewApp {
  private state!: AppState;
  private engine: ReviewEngine | null = null;
  private audioCtx: AudioContext | null = null;
  private online = navigator.onLine;
  private unsubscribe: (() => void) | null = null;
  private lastStatus: EngineStatus | null = null;

  async boot(): Promise<void> {
    // 只拉清单（小 JSON），没有任何试听时不会触碰录音文件（要求 4）
    const resp = await fetch('./data/manifest.json', { cache: 'no-store' });
    if (!resp.ok) throw new Error(`清单加载失败 HTTP ${resp.status}`);
    const manifest = (await resp.json()) as Manifest;

    const first = manifest.workOrders[0];
    const saved = loadState(first.id);
    this.state = {
      manifest,
      workOrderId: first.id,
      version: saved?.version ?? 'pre',
      jobTime: saved?.jobTimeSec ?? first.versions.pre.preRollSec,
      selectedStrikeId: saved?.selectedStrikeId ?? null,
      marks: saved?.marks ?? {},
    };

    this.renderSidebar();
    this.openWorkOrder(this.state.workOrderId, true);
    this.bindGlobal();
  }

  private get workOrder(): WorkOrder {
    const wo = this.state.manifest.workOrders.find((w) => w.id === this.state.workOrderId);
    if (!wo) throw new Error('工单不存在');
    return wo;
  }

  // ---------- 工单切换 / 引擎装配 ----------

  private openWorkOrder(id: string, initial = false): void {
    const saved = loadState(id);
    this.state.workOrderId = id;
    if (saved) {
      this.state.version = saved.version;
      this.state.jobTime = saved.jobTimeSec;
      this.state.selectedStrikeId = saved.selectedStrikeId;
      this.state.marks = saved.marks;
    } else {
      const wo = this.state.manifest.workOrders.find((w) => w.id === id)!;
      this.state.version = 'pre';
      this.state.jobTime = wo.versions.pre.preRollSec;
      this.state.selectedStrikeId = null;
      this.state.marks = {};
    }
    this.teardownEngine();
    this.renderSidebar();
    this.renderMain();
    if (!initial) this.persist();
  }

  private ensureEngine(): ReviewEngine {
    if (this.engine) return this.engine;
    if (!this.audioCtx) {
      const Ctor: typeof AudioContext =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new Ctor();
    }
    const engine = new ReviewEngine(this.workOrder, {
      ctx: this.audioCtx,
      baseUrl: '.',
      // 箭头函数实时读取字段，_debugSetOnline / online 事件后引擎立即生效
      isOnline: () => this.online,
      sampleRate: this.state.manifest.sampleRate,
      bytesPerSample: this.state.manifest.bytesPerSample,
    });
    this.engine = engine;
    this.unsubscribe = engine.subscribe((s) => this.onEngineStatus(s));
    return engine;
  }

  private teardownEngine(): void {
    this.engine?.dispose();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.engine = null;
    this.lastStatus = null;
  }

  // ---------- 持久化 ----------

  private persist(): void {
    const ps: PersistedState = {
      workOrderId: this.state.workOrderId,
      version: this.state.version,
      jobTimeSec: this.state.jobTime,
      selectedStrikeId: this.state.selectedStrikeId,
      marks: this.state.marks,
    };
    saveState(ps);
  }

  // ---------- 渲染：侧栏 ----------

  private renderSidebar(): void {
    const net = $('#netPill');
    net.className = `net-pill${this.online ? '' : ' offline'}`;
    net.innerHTML = `<span class="dot"></span>${
      this.online ? '在线（可抓取分片）' : '断线（仅已缓存分片可听）'
    }`;

    const list = $('#woList');
    list.innerHTML = '';
    for (const wo of this.state.manifest.workOrders) {
      const btn = document.createElement('button');
      btn.className = `wo-item${wo.id === this.state.workOrderId ? ' active' : ''}`;
      const preLen = (wo.versions.pre.fileSize / 1024 / 1024).toFixed(1);
      const postLen = (wo.versions.post.fileSize / 1024 / 1024).toFixed(1);
      btn.innerHTML = `
        <span class="wo-id">${wo.id}</span>
        <span class="wo-title">${wo.title}</span>
        <span class="wo-meta">${wo.instrument} · ${Math.round(wo.durationSec / 60)}min · 两版 ${preLen}+${postLen} MiB</span>`;
      btn.addEventListener('click', () => this.openWorkOrder(wo.id));
      list.appendChild(btn);
    }
  }

  // ---------- 渲染：主区 ----------

  private renderMain(): void {
    const wo = this.workOrder;
    $('#woTitle').textContent = wo.title;
    $('#woMeta').innerHTML = `
      <span class="tag">${wo.id}</span>
      <span class="tag">${wo.instrument}</span>
      <span class="tag">${wo.technician}</span>
      <span class="tag">轴长 ${Math.round(wo.durationSec / 60)} 分钟</span>
      <span class="tag">敲键 ${wo.strikes.length} 次</span>`;

    this.renderVersionPanel();
    this.renderTimeline();
    this.renderStrikeTable();
    this.updateClock(this.state.jobTime);
    this.updateStatusStatic();
  }

  private renderVersionPanel(): void {
    const wo = this.workOrder;
    for (const v of ['pre', 'post'] as VersionKey[]) {
      const btn = $(`#ver-${v}`) as HTMLButtonElement;
      btn.className = v === this.state.version ? 'active' : '';
      btn.setAttribute('aria-pressed', String(v === this.state.version));
      btn.textContent = wo.versions[v].label;
    }
    const hints = $('#versionHints');
    hints.innerHTML = '';
    for (const v of ['pre', 'post'] as VersionKey[]) {
      const meta = wo.versions[v];
      const chip = document.createElement('span');
      chip.className = 'chip offset';
      chip.textContent = `${meta.label}起点偏差 +${meta.preRollSec.toFixed(1)}s`;
      hints.appendChild(chip);
      for (const g of meta.gaps) {
        const gc = document.createElement('span');
        gc.className = 'chip gap';
        gc.textContent = `${meta.label}缺录 ${formatClock(g.startSec)}–${formatClock(g.endSec)}`;
        hints.appendChild(gc);
      }
    }
  }

  private renderTimeline(): void {
    const wo = this.workOrder;
    const tl = $('#timeline');
    tl.innerHTML = '';
    const meta = wo.versions[this.state.version];

    for (const g of meta.gaps) {
      const band = document.createElement('div');
      band.className = 'gap-band';
      band.style.left = `${(g.startSec / wo.durationSec) * 100}%`;
      band.style.width = `${((g.endSec - g.startSec) / wo.durationSec) * 100}%`;
      band.innerHTML = '<span class="gap-label">缺录</span>';
      tl.appendChild(band);
    }

    for (const s of wo.strikes) {
      const dot = document.createElement('button');
      const available = s.versions[this.state.version].available;
      dot.className = `strike-dot${s.suspect ? ' suspect' : ''}${
        s.id === this.state.selectedStrikeId ? ' selected' : ''
      }${available ? '' : ' muted-ver'}`;
      dot.dataset.strikeId = String(s.id);
      dot.style.left = `${(s.jobTimeSec / wo.durationSec) * 100}%`;
      dot.title = `#${s.id} ${s.keyLabel} @ ${formatClock(s.jobTimeSec)}${
        available ? '' : '（该版缺录）'
      }`;
      dot.setAttribute(
        'aria-label',
        `敲键 ${s.id}，${s.keyLabel}，工单时刻 ${s.jobTimeSec.toFixed(1)} 秒`,
      );
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectStrike(s.id, true);
      });
      tl.appendChild(dot);
    }

    const head = document.createElement('div');
    head.className = 'playhead';
    head.id = 'playhead';
    head.style.left = `${(this.state.jobTime / wo.durationSec) * 100}%`;
    tl.appendChild(head);
    tl.setAttribute('aria-valuemax', String(Math.round(wo.durationSec)));
    tl.setAttribute('aria-valuenow', String(Math.round(this.state.jobTime)));

    const axis = $('#axis');
    axis.innerHTML = '';
    const ticks = 6;
    for (let i = 0; i <= ticks; i++) {
      const t = (wo.durationSec * i) / ticks;
      const span = document.createElement('span');
      span.style.left = `${(i / ticks) * 100}%`;
      span.textContent = formatClock(t);
      axis.appendChild(span);
    }
  }

  private renderStrikeTable(): void {
    const wo = this.workOrder;
    const tbody = $('#strikeRows');
    tbody.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const s of wo.strikes) {
      const tr = document.createElement('tr');
      if (s.id === this.state.selectedStrikeId) tr.classList.add('selected');
      tr.dataset.id = String(s.id);
      const mark = this.state.marks[markKey(wo.id, s.id)];
      const marked = !!mark?.marked;
      const availPre = s.versions.pre.available;
      const availPost = s.versions.post.available;
      tr.innerHTML = `
        <td class="num">#${s.id}</td>
        <td>${s.keyLabel} <span style="color:var(--muted)">M${s.midi}</span></td>
        <td class="time">${formatClock(s.jobTimeSec)}</td>
        <td class="num">${s.velocity}</td>
        <td>${s.suspect ? '<span class="suspect-flag">疑似杂音</span>' : ''}</td>
        <td>
          <span class="avail ${availPre ? 'yes' : 'no'}">前 ${availPre ? '可听' : '缺录'}</span>
          <span class="avail ${availPost ? 'yes' : 'no'}">后 ${availPost ? '可听' : '缺'}</span>
        </td>
        <td><button class="mark-btn" aria-pressed="${marked}">${
        marked ? '★ 已标记' : '☆ 标记复核'
      }</button></td>
        <td><input class="note-input" value="${escapeHtml(mark?.note ?? s.note ?? '')}" aria-label="复核备注"></td>`;
      tr.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).tagName === 'INPUT') return;
        this.selectStrike(s.id, true);
      });
      tr.querySelector('.mark-btn')!.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleMark(s);
      });
      const noteInput = tr.querySelector('.note-input') as HTMLInputElement;
      noteInput.addEventListener('click', (e) => e.stopPropagation());
      noteInput.addEventListener('input', () => this.updateNote(s, noteInput.value));
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  // ---------- 交互 ----------

  private selectStrike(strikeId: number, autoplay: boolean): void {
    this.state.selectedStrikeId = strikeId;
    const s = this.workOrder.strikes.find((x) => x.id === strikeId);
    if (!s) return;
    this.state.jobTime = s.jobTimeSec;
    this.persist();
    this.refreshSelectionView();
    if (autoplay) {
      const engine = this.ensureEngine();
      void engine.play(s.jobTimeSec, this.state.version);
    }
  }

  private toggleMark(s: Strike): void {
    const key = markKey(this.workOrder.id, s.id);
    const cur = this.state.marks[key];
    if (cur?.marked) {
      delete this.state.marks[key];
    } else {
      this.state.marks[key] = {
        strikeId: s.id,
        marked: true,
        note: cur?.note ?? s.note ?? '',
        updatedAt: new Date().toISOString(),
      };
    }
    this.persist();
    const row = $(`tr[data-id="${s.id}"] .mark-btn`) as HTMLButtonElement;
    const marked = !!this.state.marks[key]?.marked;
    row.setAttribute('aria-pressed', String(marked));
    row.textContent = marked ? '★ 已标记' : '☆ 标记复核';
  }

  private updateNote(s: Strike, note: string): void {
    const key = markKey(this.workOrder.id, s.id);
    const cur = this.state.marks[key];
    this.state.marks[key] = {
      strikeId: s.id,
      marked: cur?.marked ?? false,
      note,
      updatedAt: new Date().toISOString(),
    };
    this.persist();
  }

  private refreshSelectionView(): void {
    const head = $('#playhead');
    head.style.left = `${(this.state.jobTime / this.workOrder.durationSec) * 100}%`;
    document.querySelectorAll<HTMLElement>('.strike-dot').forEach((d) => d.classList.remove('selected'));
    if (this.state.selectedStrikeId !== null) {
      document
        .querySelector<HTMLElement>(`.strike-dot[data-strike-id="${this.state.selectedStrikeId}"]`)
        ?.classList.add('selected');
    }
    document.querySelectorAll('#strikeRows tr').forEach((tr) => {
      tr.classList.toggle('selected', Number((tr as HTMLElement).dataset.id) === this.state.selectedStrikeId);
    });
    this.updateClock(this.state.jobTime);
    this.scrollSelectedRow();
  }

  private scrollSelectedRow(): void {
    if (this.state.selectedStrikeId === null) return;
    const row = document.querySelector(`tr[data-id="${this.state.selectedStrikeId}"]`);
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private switchVersion(v: VersionKey): void {
    if (v === this.state.version) return;
    // 保留工单时刻：引擎内部以同一 jobTime 重新锚定新版本
    const keep = this.engine ? this.engine.jobTime : this.state.jobTime;
    this.state.version = v;
    this.state.jobTime = keep;
    this.persist();
    this.renderVersionPanel();
    this.renderTimeline();
    this.renderStrikeTable();
    this.updateStatusStatic();
    if (this.engine) this.engine.switchVersion(v, true);
  }

  private onTimelinePointer(e: PointerEvent): void {
    const tl = $('#timeline');
    const rect = tl.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const t = ratio * this.workOrder.durationSec;
    this.state.jobTime = t;
    this.state.selectedStrikeId = this.nearestStrikeId(t);
    this.persist();
    this.refreshSelectionView();
    this.engine?.seek(t);
  }

  private nearestStrikeId(t: number): number | null {
    let best: Strike | null = null;
    for (const s of this.workOrder.strikes) {
      if (!best || Math.abs(s.jobTimeSec - t) < Math.abs(best.jobTimeSec - t)) best = s;
    }
    return best && Math.abs(best.jobTimeSec - t) < 2 ? best.id : null;
  }

  // ---------- 状态回调 ----------

  private onEngineStatus(s: EngineStatus): void {
    this.lastStatus = s;
    this.state.jobTime = s.jobTimeSec;
    this.state.version = s.version;
    this.updateClock(s.jobTimeSec);
    $('#playhead').style.left = `${(s.jobTimeSec / this.workOrder.durationSec) * 100}%`;

    const msg = $('#statusMsg');
    msg.className = `msg ${
      s.state === 'blocked' ? 'blocked' : s.state === 'gap' ? 'gap' : s.state === 'loading-first' ? 'loading' : ''
    }`;
    const badge = $('#statusBadge');
    badge.className = `badge ${this.badgeClass(s)}`;
    badge.textContent = this.badgeText(s);
    msg.textContent = s.message;

    const playBtn = $('#btnPlay') as HTMLButtonElement;
    playBtn.textContent = s.state === 'playing' ? '暂停' : '播放';

    if (s.state === 'playing' || s.state === 'paused' || s.state === 'ended') this.persist();
  }

  private badgeClass(s: EngineStatus): string {
    if (s.positionKind === 'gap' || s.state === 'gap') return 'gap';
    if (s.state === 'loading-first') return 'loading';
    if (s.state === 'blocked') return 'blocked';
    return 'ready';
  }

  private badgeText(s: EngineStatus): string {
    if (s.positionKind === 'gap' || s.state === 'gap') return '缺录';
    if (s.state === 'loading-first') return '等候';
    if (s.state === 'blocked') return '取片失败';
    if (s.state === 'playing') return '播放中';
    return '就绪';
  }

  private updateStatusStatic(): void {
    const kind = classifyPosition(this.workOrder.versions[this.state.version], this.state.jobTime);
    const badge = $('#statusBadge');
    badge.className = `badge ${kind === 'gap' ? 'gap' : 'ready'}`;
    badge.textContent = kind === 'gap' ? '缺录' : '就绪';
    const msg = $('#statusMsg');
    msg.className = 'msg';
    msg.textContent =
      kind === 'gap'
        ? `当前版本在 ${formatClock(this.state.jobTime)} 缺录，播放时自动跳到下一可听位置`
        : `${this.workOrder.versions[this.state.version].label} · 定位 ${formatClock(this.state.jobTime)}`;
  }

  private updateClock(t: number): void {
    $('#clockNow').textContent = formatClock(t);
    $('#clockTotal').textContent = formatClock(this.workOrder.durationSec);
  }

  // ---------- 全局事件 ----------

  private bindGlobal(): void {
    $('#timeline').addEventListener('pointerdown', (e) => this.onTimelinePointer(e as PointerEvent));

    $('#ver-pre').addEventListener('click', () => this.switchVersion('pre'));
    $('#ver-post').addEventListener('click', () => this.switchVersion('post'));

    $('#btnPlay').addEventListener('click', () => {
      const engine = this.ensureEngine();
      if (engine.isPlaying) engine.pause();
      else void engine.play(this.state.jobTime, this.state.version);
    });
    $('#btnStop').addEventListener('click', () => {
      this.ensureEngine().stop();
    });
    $('#btnBack').addEventListener('click', () => this.jumpRelative(-2));
    $('#btnFwd').addEventListener('click', () => this.jumpRelative(2));
    $('#btnRetry').addEventListener('click', () => this.ensureEngine().retryAfterReconnect());

    window.addEventListener('online', () => {
      this.online = true;
      this.renderSidebar();
      this.ensureEngine().retryAfterReconnect();
    });
    window.addEventListener('offline', () => {
      this.online = false;
      this.renderSidebar();
    });

    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  private jumpRelative(delta: number): void {
    const t = Math.max(0, Math.min(this.workOrder.durationSec, this.state.jobTime + delta));
    this.state.jobTime = t;
    this.persist();
    this.refreshSelectionView();
    this.engine?.seek(t);
  }

  private onKey(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const engine = this.engine;
    switch (e.key) {
      case ' ':
        e.preventDefault();
        if (!engine) {
          void this.ensureEngine().play(this.state.jobTime, this.state.version);
        } else if (engine.isPlaying) engine.pause();
        else void engine.play(this.state.jobTime, this.state.version);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        this.jumpRelative(e.shiftKey ? -10 : -2);
        break;
      case 'ArrowRight':
        e.preventDefault();
        this.jumpRelative(e.shiftKey ? 10 : 2);
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.stepStrike(-1);
        break;
      case 'ArrowDown':
        e.preventDefault();
        this.stepStrike(1);
        break;
      case '1':
        this.switchVersion('pre');
        break;
      case '2':
        this.switchVersion('post');
        break;
      case 'm':
      case 'M': {
        if (this.state.selectedStrikeId !== null) {
          const s = this.workOrder.strikes.find((x) => x.id === this.state.selectedStrikeId);
          if (s) this.toggleMark(s);
        }
        break;
      }
      case 'r':
      case 'R':
        this.ensureEngine().retryAfterReconnect();
        break;
      default:
        break;
    }
  }

  private stepStrike(dir: -1 | 1): void {
    const strikes = this.workOrder.strikes;
    const idx = strikes.findIndex((s) => s.id === this.state.selectedStrikeId);
    const next = strikes[Math.min(strikes.length - 1, Math.max(0, (idx === -1 ? 0 : idx) + dir))];
    if (next) this.selectStrike(next.id, true);
  }

  // ---------- 自动化复算入口（verify.mjs） ----------

  /** @internal 测试：读取当前应用状态快照 */
  _debugState(): Readonly<AppState> {
    return this.state;
  }

  /** @internal 测试：取当前引擎（可能为空） */
  _debugEngine(): ReviewEngine | null {
    return this.engine;
  }

  /** @internal 测试：强制在线/离线判定，离线时 store 直接短路不触网 */
  _debugSetOnline(value: boolean): void {
    this.online = value;
    this.renderSidebar();
  }

  /** @internal 测试：某分片是否已缓存 */
  _debugChunkReady(version: VersionKey, index: number): boolean {
    return this.engine?.chunkStore.getState(version, index) === 'ready';
  }

  /** @internal 测试：当前版本已缓存分片数 */
  _debugCachedCount(version: VersionKey): number {
    return this.engine?.chunkStore.cachedCount(version) ?? 0;
  }

  /** @internal 测试：显式装配引擎并返回 */
  _debugEnsureEngine(): ReviewEngine {
    return this.ensureEngine();
  }

  /** @internal 测试：选择敲键但不自动播放 */
  _debugSelectOnly(strikeId: number): void {
    this.selectStrike(strikeId, false);
  }

  /** @internal 测试：切换工单 */
  _debugOpenWorkOrder(id: string): void {
    this.openWorkOrder(id);
  }
}

function markKey(woId: string, strikeId: number): string {
  return `${woId}#${strikeId}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

const app = new ReviewApp();
app.boot().catch((err) => {
  $('#app').innerHTML = `<pre style="padding:24px;color:var(--bad)">启动失败：${escapeHtml(
    String(err?.message ?? err),
  )}</pre>`;
  console.error(err);
});

// 测试钩子（verify.mjs 使用，不影响正常使用）
declare global {
  interface Window {
    reviewApp?: ReviewApp;
  }
}
window.reviewApp = app;

// 仅供自动化复算访问内部状态（页面自身不依赖）
export type { ReviewApp };
