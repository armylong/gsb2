// 懒加载的 3D 试片模块入口。
// 只有主入口在用户首次打开试片时才会 dynamic import 本文件，
// 进而加载 renderer / shaders / textures / geometry 等全部真实 3D 代码与程序化纹理逻辑。

import { DEFAULT_LIGHT, MATERIALS, type MaterialDef, type MaterialId } from '../data/materials';
import {
  checkpoint,
  FrameMeter,
  InitAbortedError,
  registry,
  type FrameStats,
  type TrackedSession,
} from '../debug/registry';
import { CouponRenderer } from './webgl/renderer';
import { buildSurfaceTextures } from './webgl/textures';

export interface LightState {
  az: number;
  el: number;
  intensity: number;
}

export interface HudState extends LightState {
  fps: number;
  loops: number;
}

export interface CreateSessionOptions {
  materialId: MaterialId;
  host: HTMLElement;
  /** 每次开/关意图对应一个 AbortSignal，过期初始化在此信号上中止 */
  signal: AbortSignal;
  onLightChange?: (light: LightState) => void;
  onHud?: (hud: HudState) => void;
  onInteract?: () => void;
}

export interface PixelHash {
  hash: number;
  meanLuminance: number;
}

export interface StageSession {
  readonly id: string;
  readonly materialId: MaterialId;
  frameCount: number;
  loopActive: boolean;
  contextLost: boolean;
  setLight(az: number, el: number, intensity: number): void;
  resetLight(): void;
  /** 以基准光源渲染一帧并导出固定预览 dataURL，随后恢复用户当前光源 */
  captureFixedPreview(): string;
  readPixelHash(): PixelHash | null;
  loseContext(): boolean;
  restoreContext(): boolean;
  getStats(): FrameStats;
  dispose(): void;
}

let sessionSequence = 0;

class SwatchSession implements StageSession, TrackedSession {
  readonly id: string;
  readonly materialId: MaterialId;
  frameCount = 0;
  loopActive = false;
  contextLost = false;

  private readonly opts: CreateSessionOptions;
  private readonly renderer: CouponRenderer;
  private readonly canvas: HTMLCanvasElement;
  private readonly meter = new FrameMeter();

  private rafId = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;
  private hudLastPush = 0;
  private light: LightState = { ...DEFAULT_LIGHT };
  private drag: { pointerId: number; startX: number; startY: number; az: number; el: number } | null = null;

  constructor(opts: CreateSessionOptions, renderer: CouponRenderer, canvas: HTMLCanvasElement) {
    this.opts = opts;
    this.renderer = renderer;
    this.canvas = canvas;
    this.materialId = opts.materialId;
    this.id = `swatch-${++sessionSequence}`;
  }

  start(): void {
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerUp);
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.renderer.resizeIfNeeded();
      });
      this.resizeObserver.observe(this.canvas.parentElement ?? this.canvas);
    }

    registry.registerSession(this);
    registry.markLoopStart(this);
    this.rafId = requestAnimationFrame(this.tick);
  }

  getStats(): FrameStats {
    return this.meter.stats();
  }

  setLight(az: number, el: number, intensity: number): void {
    this.applyLight(az, el, intensity);
  }

  resetLight(): void {
    this.applyLight(DEFAULT_LIGHT.az, DEFAULT_LIGHT.el, DEFAULT_LIGHT.intensity);
  }

  private applyLight(az: number, el: number, intensity: number): void {
    this.light = { az, el, intensity };
    this.renderer.setLight(az, el, intensity);
    this.opts.onLightChange?.({ ...this.light });
  }

  captureFixedPreview(): string {
    const saved = { ...this.light };
    this.applyLight(DEFAULT_LIGHT.az, DEFAULT_LIGHT.el, DEFAULT_LIGHT.intensity);
    this.renderer.renderFrame();
    const url = this.canvas.toDataURL('image/png');
    this.applyLight(saved.az, saved.el, saved.intensity);
    this.renderer.renderFrame();
    return url;
  }

  readPixelHash(): PixelHash | null {
    return this.renderer.readPixelHash();
  }

  loseContext(): boolean {
    return this.renderer.simulateContextLoss();
  }

  restoreContext(): boolean {
    return this.renderer.simulateContextRestore();
  }

  private handleContextLost = (event: Event): void => {
    // 必须 preventDefault，浏览器才会在后续 restoreContext / 环境恢复时触发 restored
    event.preventDefault();
    this.contextLost = true;
    this.renderer.setLost(true);
    registry.noteContextLost(this.materialId);
  };

  private handleContextRestored = (): void => {
    try {
      this.renderer.buildResources();
      this.renderer.setLost(false);
      this.contextLost = false;
      registry.noteContextRestored(this.materialId);
    } catch (error) {
      registry.noteContextError(error instanceof Error ? error.message : String(error));
    }
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      /* 某些环境下捕获可能失败，移动事件仍可由画布监听处理 */
    }
    this.drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      az: this.light.az,
      el: this.light.el,
    };
    this.canvas.classList.add('is-dragging');
    this.opts.onInteract?.();
    event.preventDefault();
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (!this.drag || event.pointerId !== this.drag.pointerId) return;
    const dx = event.clientX - this.drag.startX;
    const dy = event.clientY - this.drag.startY;
    // 向右拖 → 方位角增大（光源绕到画面右侧）；向上拖 → 仰角升高
    this.applyLight(
      this.drag.az + dx * 0.42,
      this.drag.el - dy * 0.42,
      this.light.intensity,
    );
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (!this.drag || event.pointerId !== this.drag.pointerId) return;
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    this.drag = null;
    this.canvas.classList.remove('is-dragging');
  };

  private tick = (now: number): void => {
    if (this.disposed) return;
    // 先续帧，保证 dispose 时 cancelAnimationFrame 能精确停掉当前链
    this.rafId = requestAnimationFrame(this.tick);

    const renderStart = performance.now();
    if (!this.contextLost) {
      this.renderer.renderFrame();
    }
    const renderMs = performance.now() - renderStart;
    this.meter.tick(now, this.contextLost ? 0 : renderMs);
    this.frameCount += 1;

    if (now - this.hudLastPush > 250) {
      this.hudLastPush = now;
      this.opts.onHud?.({
        ...this.light,
        fps: Math.round(this.meter.stats().fps),
        loops: registry.activeLoopCount,
      });
    }
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();

    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerUp);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    registry.markLoopStop(this);
    this.renderer.dispose();
    registry.unregisterSession(this);
    this.canvas.remove();
  }
}

/**
 * 创建一次试片会话。整个过程是可中止的：
 * 纹理生成、GL 初始化前后都检查 AbortSignal；
 * 若在初始化期间被退出 / 被更新的试片取代，已创建的 GL 资源会被完整释放。
 */
export async function createSwatchSession(options: CreateSessionOptions): Promise<StageSession> {
  const def: MaterialDef | undefined = MATERIALS[options.materialId];
  if (!def) throw new Error(`未知材质：${options.materialId}`);

  const canvas = document.createElement('canvas');
  canvas.className = 'stage-canvas';
  canvas.dataset.stageCanvas = options.materialId;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `${def.name}的实时三维光照试片，按住拖动可旋转主光源`);
  options.host.appendChild(canvas);

  let renderer: CouponRenderer | null = null;
  let session: SwatchSession | null = null;

  try {
    const textures = await buildSurfaceTextures(def.render, options.signal);
    if (options.signal.aborted) throw new InitAbortedError();

    renderer = new CouponRenderer(canvas, def, textures);
    session = new SwatchSession(options, renderer, canvas);
    session.start();

    // 让首帧有机会上屏，并再次检查是否已被退出/取代
    await checkpoint(options.signal);
    if (options.signal.aborted) {
      session.dispose();
      session = null;
      throw new InitAbortedError();
    }
    return session;
  } catch (error) {
    if (session) {
      session.dispose();
    } else {
      renderer?.dispose();
      canvas.remove();
    }
    throw error;
  }
}
