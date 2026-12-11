import { ReviewSession } from './session';
import { StackScene, type SceneStats } from './scene';
import { LINK_PROFILES, loadConditions, saveConditions, type Conditions } from '../state/conditions';

interface ShiftInfo {
  shiftId: string;
  boxes: number;
  bytes: number;
  startedAt: string;
}

type Phase = 'idle' | 'loading' | 'ready' | 'error';

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/**
 * 复盘视图。视图自己再持一层“当前会话引用”守卫：
 * 即使旧会话的回调漏过内部 epoch 检查（理论上不会），引用不匹配也不会写 UI。
 */
export class ReviewView {
  readonly root: HTMLElement;
  private session: ReviewSession | null = null;
  private scene: StackScene | null = null;
  private phase: Phase = 'idle';
  private viewEpoch = 0;
  private shifts: ShiftInfo[] = [];
  private conditions: Conditions;
  private staleLog: { t: number; text: string }[] = [];

  private shiftSel!: HTMLSelectElement;
  private profileSel!: HTMLSelectElement;
  private startBtn!: HTMLButtonElement;
  private exitBtn!: HTMLButtonElement;
  private retryBtn!: HTMLButtonElement;
  private progressBar!: HTMLDivElement;
  private progressText!: HTMLDivElement;
  private statusLine!: HTMLDivElement;
  private staleLine!: HTMLDivElement;
  private stage!: HTMLDivElement;
  private controls!: HTMLDivElement;
  private playBtn!: HTMLButtonElement;
  private seek!: HTMLInputElement;
  private speedSel!: HTMLSelectElement;
  private statsLine!: HTMLDivElement;
  private epochLine!: HTMLDivElement;
  private resizeObs: ResizeObserver | null = null;

  constructor() {
    this.conditions = loadConditions();
    this.root = h('div', { class: 'review-view' });
    this.renderShell();
    void this.loadShifts();
  }

  private renderShell(): void {
    this.shiftSel = h('select', { 'aria-label': '选择班次' }) as HTMLSelectElement;
    this.profileSel = h('select', { 'aria-label': '链路画像' }) as HTMLSelectElement;
    for (const [key, p] of Object.entries(LINK_PROFILES)) {
      const opt = h('option', { value: key }, p.label);
      if (key === this.conditions.linkProfile) opt.setAttribute('selected', '');
      this.profileSel.append(opt);
    }
    this.profileSel.addEventListener('change', () => {
      this.conditions.linkProfile = this.profileSel.value;
      saveConditions(this.conditions);
    });

    this.startBtn = h('button', { class: 'primary', id: 'rv-start' }, '开始复盘加载');
    this.exitBtn = h('button', { class: 'ghost', id: 'rv-exit', hidden: '' }, '退出本次复盘');
    this.retryBtn = h('button', { class: 'primary', id: 'rv-retry', hidden: '' }, '重试');
    this.startBtn.addEventListener('click', () => void this.start());
    this.exitBtn.addEventListener('click', () => this.exitToIdle());
    this.retryBtn.addEventListener('click', () => void this.start());

    // 切班 = 先彻底拆掉旧会话再开新的；加载中也允许切
    this.shiftSel.addEventListener('change', () => {
      if (this.phase === 'loading' || this.phase === 'ready') void this.start();
    });

    const toolbar = h('div', { class: 'toolbar' },
      h('label', {}, '班次', this.shiftSel),
      h('label', {}, '链路', this.profileSel),
      this.startBtn, this.exitBtn, this.retryBtn,
    );

    this.progressBar = h('div', { class: 'progress-track', hidden: '' },
      h('div', { class: 'progress-fill' }),
    );
    this.progressText = h('div', { class: 'progress-text' });
    this.statusLine = h('div', { class: 'status-line' }, '选择班次后开始加载。加载中可随时退出或切换班次。');
    this.staleLine = h('div', { class: 'stale-line', 'aria-live': 'polite' });
    this.epochLine = h('div', { class: 'epoch-line' });

    this.stage = h('div', { class: 'stage', hidden: '' });
    this.playBtn = h('button', { class: 'ghost' }, '▶ 回放');
    this.playBtn.addEventListener('click', () => {
      if (!this.scene) return;
      if (this.playBtn.textContent?.startsWith('▶')) {
        this.scene.play();
        this.playBtn.textContent = '⏸ 暂停';
      } else {
        this.scene.pause();
        this.playBtn.textContent = '▶ 回放';
      }
    });
    this.seek = h('input', { type: 'range', min: '0', max: '100', value: '0' }) as HTMLInputElement;
    this.seek.addEventListener('input', () => {
      this.scene?.seek(Number(this.seek.value));
    });
    this.speedSel = h('select', { 'aria-label': '回放速度' }) as HTMLSelectElement;
    for (const s of ['1', '2', '4']) {
      const opt = h('option', { value: s }, `${s}×`);
      if (s === '1') opt.setAttribute('selected', '');
      this.speedSel.append(opt);
    }
    this.speedSel.addEventListener('change', () => this.scene?.setSpeed(Number(this.speedSel.value)));
    this.statsLine = h('div', { class: 'stats-line' });
    this.controls = h('div', { class: 'playback', hidden: '' },
      this.playBtn, this.seek, this.speedSel, this.statsLine,
    );

    this.root.append(
      toolbar,
      h('div', { class: 'progress-wrap' }, this.progressBar, this.progressText),
      this.statusLine,
      this.stage,
      this.controls,
      this.staleLine,
      this.epochLine,
    );
  }

  private async loadShifts(): Promise<void> {
    try {
      const resp = await fetch(`${location.origin}/api/shifts`);
      const data = (await resp.json()) as { shifts: ShiftInfo[] };
      this.shifts = data.shifts;
      this.shiftSel.replaceChildren();
      for (const s of this.shifts) {
        this.shiftSel.append(
          h('option', { value: s.shiftId }, `${s.shiftId}（${s.boxes.toLocaleString()} 箱）`),
        );
      }
    } catch {
      this.statusLine.textContent = '班次列表获取失败，请确认本地服务已启动。';
    }
  }

  private setPhase(p: Phase): void {
    this.phase = p;
    this.startBtn.hidden = p === 'loading' || p === 'ready';
    this.exitBtn.hidden = p === 'idle' || p === 'error';
    this.retryBtn.hidden = p !== 'error';
    this.progressBar.hidden = p !== 'loading';
    this.shiftSel.disabled = false; // 加载中也要能切班
  }

  /** 启动（或切换到）一次复盘。每次调用 viewEpoch +1，旧会话的一切迟到回调都无法再写 UI。 */
  async start(): Promise<void> {
    const myViewEpoch = ++this.viewEpoch;
    this.teardownActive(); // 先拆旧的（断流 / terminate / 释放 WebGL）
    const shiftId = this.shiftSel.value;
    if (!shiftId) {
      this.statusLine.textContent = '暂无可用班次。';
      return;
    }
    this.setPhase('loading');
    this.controls.hidden = true;
    this.stage.hidden = true;
    this.progressText.textContent = '连接数据流…';
    (this.progressBar.firstElementChild as HTMLElement).style.width = '0%';
    this.epochLine.textContent = `当前复盘会话 epoch=${myViewEpoch}，班次=${shiftId}`;

    const session = new ReviewSession(
      { shiftId },
      {
        onProgress: (percent, parsed, loaded, total) => {
          if (this.viewEpoch !== myViewEpoch) return; // 视图级守卫
          if (parsed >= 0) {
            this.progressText.textContent = `解析中：已解析 ${parsed.toLocaleString()} 箱`;
          } else {
            const pct = percent >= 0 ? Math.min(100, percent) : 0;
            (this.progressBar.firstElementChild as HTMLElement).style.width = `${pct}%`;
            this.progressText.textContent = total
              ? `下载中：${(loaded / 1024).toFixed(0)} KB / ${(total / 1024).toFixed(0)} KB（${pct.toFixed(1)}%）`
              : `下载中：${(loaded / 1024).toFixed(0)} KB`;
          }
        },
        onReady: (payload) => {
          if (this.viewEpoch !== myViewEpoch) {
            this.pushStale('onReady 迟到，已丢弃');
            return;
          }
          this.enterReady(payload, myViewEpoch);
        },
        onError: (message) => {
          if (this.viewEpoch !== myViewEpoch) {
            this.pushStale(`onError 迟到：${message}`);
            return;
          }
          this.setPhase('error');
          this.statusLine.textContent = `加载失败：${message}`;
        },
        onStale: (reason) => this.pushStale(reason),
      },
    );
    this.session = session;
    await session.start(this.profileSel.value);
  }

  private enterReady(payload: import('./protocol').StackPayload, epoch: number): void {
    this.setPhase('ready');
    this.statusLine.textContent = `加载完成：${payload.count.toLocaleString()} 箱，网格 ${payload.gridW}×${payload.gridD}`;
    this.progressText.textContent = '';
    this.stage.hidden = false;
    this.controls.hidden = false;
    this.stage.replaceChildren();
    const scene = new StackScene(this.stage, (s: SceneStats) => this.updateStats(s));
    this.scene = scene;
    scene.load(payload);
    this.resizeObs?.disconnect();
    this.resizeObs = new ResizeObserver(() => {
      if (this.stage.clientWidth) scene.resize(this.stage.clientWidth, this.stage.clientHeight);
    });
    this.resizeObs.observe(this.stage);
    this.seek.value = '0';
    this.playBtn.textContent = '▶ 回放';
    this.epochLine.textContent = `当前复盘会话 epoch=${epoch}，班次=${this.shiftSel.value}`;
  }

  private updateStats(s: SceneStats): void {
    this.statsLine.textContent =
      `可见 ${s.visible.toLocaleString()} / ${s.total.toLocaleString()} 箱 · ` +
      `入垛时刻 ${(s.cursorTime / 1000).toFixed(1)}s / ${(s.maxTime / 1000).toFixed(1)}s`;
    if (s.total > 0) this.seek.value = String((s.visible / s.total) * 100);
  }

  private exitToIdle(): void {
    this.viewEpoch++;
    this.teardownActive();
    this.setPhase('idle');
    this.stage.hidden = true;
    this.controls.hidden = true;
    this.progressText.textContent = '';
    this.statusLine.textContent = '已退出。可选择另一个班次重新加载。';
    this.epochLine.textContent = `复盘会话已销毁，当前 viewEpoch=${this.viewEpoch}`;
  }

  private teardownActive(): void {
    this.session?.teardown();
    this.session = null;
    this.scene?.dispose();
    this.scene = null;
    this.resizeObs?.disconnect();
    this.resizeObs = null;
  }

  private pushStale(text: string): void {
    const fmt = (t: number) =>
      new Date(t).toLocaleTimeString('zh-CN', { hour12: false }) +
      '.' + String(t % 1000).padStart(3, '0');
    this.staleLog.push({ t: Date.now(), text });
    this.staleLog = this.staleLog.slice(-4);
    this.staleLine.innerHTML = '';
    this.staleLine.append(
      h('div', { class: 'stale-title' }, `迟到事件拦截（${this.staleLog.length} 条，均未写入当前班次）：`),
    );
    for (const e of this.staleLog) {
      this.staleLine.append(h('div', { class: 'stale-item' }, `${fmt(e.t)} · ${e.text}`));
    }
  }

  /** 路由离开时调用：确保后台没有任何复盘工作残留。 */
  dispose(): void {
    this.viewEpoch++;
    this.teardownActive();
    this.staleLog = [];
  }
}
