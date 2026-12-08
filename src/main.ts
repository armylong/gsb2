// 页面主入口（轻量首屏包）：
//  - 立即绘制三张 2D 固定小图、绑定列表与舞台 DOM
//  - 用「单调意图代号 + AbortController」编排懒加载 3D 会话的开/关/连点竞态
//  - 真实 3D 模块只在 open() 时 dynamic import

import './styles.css';
import { DEFAULT_LIGHT, MATERIALS, isMaterialId, type MaterialId } from './data/materials';
import { paintAllThumbnails } from './ui/thumbnails';
import { registry, type FrameStats, type LifecycleEvent } from './debug/registry';
import type { HudState, LightState, PixelHash, StageSession } from './stage/swatch-stage';

// 3D 会话相关类型以 type-only 方式引用，不会把 3D 代码打进首屏包。

export interface MatlabStatus {
  open: boolean;
  activeId: MaterialId | null;
  mode: 'live' | 'fixed';
  counters: typeof registry.counters;
  activeLoops: number;
  aliveSessions: number;
  glRenderer: string;
  glVersion: string;
  slowInitMs: number;
  sessions: ReturnType<typeof registry.snapshot>['sessions'];
  events: LifecycleEvent[];
}

export interface MatlabApi {
  /** 以编程方式打开试片（与点击卡片等价，便于真实浏览器脚本做竞态） */
  open(id: string): Promise<void>;
  /** 退出试片回到列表（与返回按钮 / Esc 等价） */
  close(): void;
  getStatus(): MatlabStatus;
  getFrameStats(id?: string): FrameStats | null;
  readPixelHash(): PixelHash | null;
  debugLoseContext(): boolean;
  debugRestoreContext(): boolean;
  /** 给初始化检查点加延迟（毫秒），用于稳定复现“初始化中退出” */
  debugSlowInit(ms: number): void;
  events(): LifecycleEvent[];
}

declare global {
  interface Window {
    __matlab?: MatlabApi;
  }
}

function mustElement<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少必需的 DOM 元素 #${id}`);
  return el as T;
}

class StageController {
  private readonly overlay = mustElement<HTMLDivElement>('stage-overlay');
  private readonly viewport = mustElement<HTMLDivElement>('stage-viewport');
  private readonly host = mustElement<HTMLDivElement>('stage-host');
  private readonly loading = mustElement<HTMLDivElement>('stage-loading');
  private readonly loadingText = mustElement<HTMLParagraphElement>('stage-loading-text');
  private readonly errorBox = mustElement<HTMLDivElement>('stage-error');
  private readonly errorText = mustElement<HTMLParagraphElement>('stage-error-text');
  private readonly fixedImg = mustElement<HTMLImageElement>('fixed-preview');

  private readonly btnBack = mustElement<HTMLButtonElement>('btn-back');
  private readonly btnErrorBack = mustElement<HTMLButtonElement>('btn-error-back');
  private readonly modeLive = mustElement<HTMLButtonElement>('mode-live');
  private readonly modeFixed = mustElement<HTMLButtonElement>('mode-fixed');
  private readonly btnReset = mustElement<HTMLButtonElement>('btn-reset-light');

  private readonly stageIndex = mustElement<HTMLSpanElement>('stage-index');
  private readonly stageName = mustElement<HTMLHeadingElement>('stage-name');
  private readonly stageEn = mustElement<HTMLParagraphElement>('stage-en');
  private readonly notesList = mustElement<HTMLUListElement>('notes-list');
  private readonly panelMeta = mustElement<HTMLDListElement>('panel-meta');

  private readonly azInput = mustElement<HTMLInputElement>('light-az');
  private readonly elInput = mustElement<HTMLInputElement>('light-el');
  private readonly intInput = mustElement<HTMLInputElement>('light-int');
  private readonly outAz = mustElement<HTMLOutputElement>('out-az');
  private readonly outEl = mustElement<HTMLOutputElement>('out-el');
  private readonly outInt = mustElement<HTMLOutputElement>('out-int');

  private readonly hudFps = mustElement<HTMLSpanElement>('hud-fps');
  private readonly hudLight = mustElement<HTMLSpanElement>('hud-light');
  private readonly hudLoops = mustElement<HTMLSpanElement>('hud-loops');
  private readonly dragHint = mustElement<HTMLParagraphElement>('drag-hint');

  private readonly dbgLoops = mustElement<HTMLElement>('dbg-loops');
  private readonly dbgSessions = mustElement<HTMLElement>('dbg-sessions');
  private readonly dbgContexts = mustElement<HTMLElement>('dbg-contexts');

  private readonly cardEls = new Map<MaterialId, HTMLElement>();

  /** 单调递增的意图代号：每次 open / close 都 +1，过期异步结果一律不得接管画面 */
  private intentSeq = 0;
  private abortController: AbortController | null = null;
  private session: StageSession | null = null;
  private activeId: MaterialId | null = null;
  private mode: 'live' | 'fixed' = 'live';
  private isOpen = false;
  private lastFocusedCard: HTMLElement | null = null;

  constructor() {
    document.querySelectorAll<HTMLElement>('.material-card').forEach((card) => {
      const id = card.dataset.id as MaterialId | undefined;
      if (id && isMaterialId(id)) this.cardEls.set(id, card);
      card.addEventListener('click', () => {
        if (id) void this.open(id);
      });
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (id) void this.open(id);
        }
      });
    });

    this.btnBack.addEventListener('click', () => this.close());
    this.btnErrorBack.addEventListener('click', () => this.close());
    this.modeLive.addEventListener('click', () => this.setMode('live'));
    this.modeFixed.addEventListener('click', () => {
      // 固定预览图要等会话就绪并捕获后才存在
      if (this.fixedImg.getAttribute('src')) this.setMode('fixed');
    });
    this.btnReset.addEventListener('click', () => {
      if (this.session) this.session.resetLight();
      else this.syncLightControls(DEFAULT_LIGHT);
    });

    this.azInput.addEventListener('input', () => {
      this.session?.setLight(Number(this.azInput.value), Number(this.elInput.value), Number(this.intInput.value));
      this.outAz.textContent = `${this.azInput.value}°`;
    });
    this.elInput.addEventListener('input', () => {
      this.session?.setLight(Number(this.azInput.value), Number(this.elInput.value), Number(this.intInput.value));
      this.outEl.textContent = `${this.elInput.value}°`;
    });
    this.intInput.addEventListener('input', () => {
      this.session?.setLight(Number(this.azInput.value), Number(this.elInput.value), Number(this.intInput.value));
      this.outInt.textContent = `${Number(this.intInput.value).toFixed(2)}×`;
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !this.overlay.hidden) this.close();
    });

    window.setInterval(() => this.updateDebugPanel(), 400);
    window.addEventListener('pagehide', () => this.close());
  }

  get activeMaterialId(): MaterialId | null {
    return this.activeId;
  }

  get currentSession(): StageSession | null {
    return this.session;
  }

  get currentMode(): 'live' | 'fixed' {
    return this.mode;
  }

  get isOverlayOpen(): boolean {
    return this.isOpen;
  }

  async open(rawId: string): Promise<void> {
    if (!isMaterialId(rawId)) {
      console.warn(`[matlab] 忽略未知试片 id：${rawId}`);
      return;
    }
    const id: MaterialId = rawId;
    const seq = ++this.intentSeq;
    registry.counters.openIntents += 1;
    registry.log('open-intent', id, `seq=${seq}`);

    // 新意图取代旧意图：中止旧初始化信号，并同步拆掉已挂载的旧会话
    this.abortController?.abort();
    const ac = new AbortController();
    this.abortController = ac;
    this.teardownSession();

    this.activeId = id;
    this.lastFocusedCard = this.cardEls.get(id) ?? null;
    this.renderStageContent(id);
    this.setMode('live', true);
    this.syncLightControls(DEFAULT_LIGHT);
    this.dragHint.classList.remove('is-quiet');

    this.overlay.hidden = false;
    this.isOpen = true;
    document.body.classList.add('stage-open');
    this.replaceHash(id);
    this.updateDebugPanel();

    // 关键拆包点：3D 渲染器 / 着色器 / 纹理代码此刻才请求
    let stageModule: typeof import('./stage/swatch-stage');
    try {
      stageModule = await import('./stage/swatch-stage');
      registry.log('open-imported', id, `seq=${seq}`);
    } catch (error) {
      if (seq === this.intentSeq) this.showError(error);
      return;
    }

    // 导入期间用户已退出或改选：后到的模块初始化不得接管画面
    if (seq !== this.intentSeq || ac.signal.aborted) {
      registry.log('open-aborted', id, 'stale after module import');
      return;
    }

    this.errorBox.hidden = true;
    this.loading.hidden = false;
    this.loadingText.textContent = '正在生成程序化纹理并编译着色器…';

    let session: StageSession;
    try {
      session = await stageModule.createSwatchSession({
        materialId: id,
        host: this.host,
        signal: ac.signal,
        onLightChange: (light: LightState) => this.syncLightControls(light),
        onHud: (hud: HudState) => this.renderHud(hud),
        onInteract: () => this.dragHint.classList.add('is-quiet'),
      });
    } catch (error) {
      if (seq !== this.intentSeq || ac.signal.aborted) {
        registry.log('open-aborted', id, error instanceof Error ? error.message : 'init aborted');
        return;
      }
      registry.log('open-error', id, error instanceof Error ? error.message : String(error));
      this.showError(error);
      return;
    }

    // 初始化期间又发生了退出/连点：这个“后到”的会话只能被销毁，不能挂载
    if (seq !== this.intentSeq || ac.signal.aborted) {
      session.dispose();
      registry.log('open-aborted', id, 'late session disposed before attach');
      return;
    }

    this.session = session;
    this.loading.hidden = true;
    registry.log('open-ready', id, session.id);

    try {
      const previewUrl = session.captureFixedPreview();
      this.fixedImg.src = previewUrl;
    } catch (error) {
      console.warn('[matlab] 固定预览图捕获失败', error);
    }
    this.updateDebugPanel();
  }

  close(): void {
    if (this.overlay.hidden && this.session === null && this.abortController === null) return;
    const seq = ++this.intentSeq;
    registry.log('close', this.activeId ?? undefined, `seq=${seq}`);
    this.abortController?.abort();
    this.abortController = null;
    this.teardownSession();

    this.overlay.hidden = true;
    this.isOpen = false;
    document.body.classList.remove('stage-open');
    this.setMode('live', true);
    this.replaceHash(null);
    this.updateDebugPanel();

    const card = this.lastFocusedCard;
    this.lastFocusedCard = null;
    this.activeId = null;
    // 焦点回到来源卡片，键盘用户与自动化都能继续操作列表
    card?.focus?.();
  }

  private teardownSession(): void {
    if (this.session) {
      this.session.dispose();
      this.session = null;
    }
    // 兜底：任何遗漏的舞台画布都不得留在宿主里（防止画面叠加）
    this.host.querySelectorAll('canvas[data-stage-canvas]').forEach((canvas) => canvas.remove());
    this.fixedImg.removeAttribute('src');
    this.fixedImg.hidden = true;
  }

  private renderStageContent(id: MaterialId): void {
    const def = MATERIALS[id];
    this.stageIndex.textContent = def.index;
    this.stageName.textContent = def.name;
    this.stageEn.textContent = def.english;
    this.notesList.replaceChildren(
      ...def.notes.map((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        return li;
      }),
    );
    this.panelMeta.replaceChildren();
    for (const spec of def.specs) {
      const dt = document.createElement('dt');
      dt.textContent = spec.label;
      const dd = document.createElement('dd');
      dd.textContent = spec.value;
      this.panelMeta.append(dt, dd);
    }
  }

  private setMode(mode: 'live' | 'fixed', force = false): void {
    if (!force && mode === 'fixed' && !this.fixedImg.getAttribute('src')) return;
    this.mode = mode;
    const live = mode === 'live';
    this.modeLive.classList.toggle('is-active', live);
    this.modeFixed.classList.toggle('is-active', !live);
    this.modeLive.setAttribute('aria-pressed', String(live));
    this.modeFixed.setAttribute('aria-pressed', String(!live));
    this.viewport.classList.toggle('mode-fixed', !live);
    this.fixedImg.hidden = live;
  }

  private syncLightControls(light: LightState): void {
    this.azInput.value = String(Math.round(light.az));
    this.elInput.value = String(Math.round(light.el));
    this.intInput.value = String(light.intensity.toFixed(2));
    this.outAz.textContent = `${Math.round(light.az)}°`;
    this.outEl.textContent = `${Math.round(light.el)}°`;
    this.outInt.textContent = `${light.intensity.toFixed(2)}×`;
    this.hudLight.textContent = `方位 ${Math.round(light.az)}° · 仰角 ${Math.round(light.el)}°`;
  }

  private renderHud(hud: HudState): void {
    this.hudFps.textContent = `${hud.fps} fps`;
    this.hudLight.textContent = `方位 ${Math.round(hud.az)}° · 仰角 ${Math.round(hud.el)}°`;
    this.hudLoops.textContent = `绘制循环 ${hud.loops}`;
  }

  private updateDebugPanel(): void {
    const snap = registry.snapshot();
    this.dbgLoops.textContent = String(snap.activeLoops);
    this.dbgSessions.textContent = String(snap.aliveSessions);
    this.dbgContexts.textContent = String(snap.counters.contextsCreated - snap.counters.contextsDisposed);
  }

  private showError(error: unknown): void {
    this.loading.hidden = true;
    this.errorBox.hidden = false;
    this.errorText.textContent = error instanceof Error ? error.message : String(error);
    registry.log('open-error', this.activeId ?? undefined, error instanceof Error ? error.message : String(error));
  }

  private replaceHash(id: MaterialId | null): void {
    const next = id ? `#swatch/${id}` : window.location.pathname + window.location.search;
    try {
      window.history.replaceState(null, '', next);
    } catch {
      /* file:// 等极端环境下 history 可能受限，忽略 */
    }
  }
}

// ---------------- 启动与核验 API ----------------

paintAllThumbnails();

const controller = new StageController();

const matlabApi: MatlabApi = {
  open: (id: string) => controller.open(id),
  close: () => controller.close(),
  getStatus: (): MatlabStatus => ({
    ...registry.snapshot(),
    open: controller.isOverlayOpen,
    activeId: controller.activeMaterialId,
    mode: controller.currentMode,
  }),
  getFrameStats: (id?: string): FrameStats | null => {
    if (id) return registry.sessions.get(id)?.getStats() ?? null;
    return controller.currentSession?.getStats() ?? registry.snapshot().sessions[0]?.stats ?? null;
  },
  readPixelHash: (): PixelHash | null => controller.currentSession?.readPixelHash() ?? null,
  debugLoseContext: () => controller.currentSession?.loseContext() ?? false,
  debugRestoreContext: () => controller.currentSession?.restoreContext() ?? false,
  debugSlowInit: (ms: number) => {
    registry.debug.slowInitMs = Number.isFinite(ms) && ms >= 0 ? ms : 0;
  },
  events: () => registry.events.slice(),
};

window.__matlab = matlabApi;
window.dispatchEvent(new CustomEvent('matlab:ready'));

// 深链：#swatch/glaze 等，便于直接打开指定试片
const deepLink = /#swatch\/(glaze|brush|matte)\b/.exec(window.location.hash);
if (deepLink && isMaterialId(deepLink[1])) {
  void controller.open(deepLink[1]);
}
