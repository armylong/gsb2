import type { CropRect } from './types';
import { SOURCE_HEIGHT, SOURCE_WIDTH } from './config';

type HandleId = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type DragMode = 'create' | 'move' | HandleId;

interface DragState {
  mode: DragMode;
  pointerId: number;
  startPoint: { x: number; y: number };
  startRect: CropRect;
  rectBeforeCreate: CropRect;
}

const MIN_SIZE = 120; // 源像素最小选区
const KEY_STEP = 12; // 方向键微调步长（源像素），Shift ×5

const EDGES: Record<HandleId, { l?: boolean; r?: boolean; t?: boolean; b?: boolean }> = {
  n: { t: true },
  s: { b: true },
  e: { r: true },
  w: { l: true },
  ne: { t: true, r: true },
  nw: { t: true, l: true },
  se: { b: true, r: true },
  sw: { b: true, l: true },
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** 把任意矩形约束到原图范围内并保证最小尺寸。 */
export function clampRect(rect: CropRect): CropRect {
  const w = clamp(Math.round(rect.w), MIN_SIZE, SOURCE_WIDTH);
  const h = clamp(Math.round(rect.h), MIN_SIZE, SOURCE_HEIGHT);
  const x = clamp(Math.round(rect.x), 0, SOURCE_WIDTH - w);
  const y = clamp(Math.round(rect.y), 0, SOURCE_HEIGHT - h);
  return { x, y, w, h };
}

function normalizeRect(a: { x: number; y: number }, b: { x: number; y: number }): CropRect {
  return clampRect({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  });
}

export class CropController {
  private rect: CropRect;
  private drag: DragState | null = null;
  private readonly box: HTMLElement;
  private readonly tag: HTMLElement;
  private readonly resizeObserver: ResizeObserver | null = null;

  constructor(
    private readonly overlay: HTMLElement,
    private readonly img: HTMLImageElement,
    initial: CropRect,
    private readonly onChange: (rect: CropRect) => void,
  ) {
    this.rect = clampRect(initial);
    this.box = this.overlay.querySelector<HTMLElement>('#crop-box')!;
    this.tag = this.overlay.querySelector<HTMLElement>('#crop-tag')!;

    this.overlay.addEventListener('pointerdown', this.onPointerDown);
    this.overlay.addEventListener('pointermove', this.onPointerMove);
    this.overlay.addEventListener('pointerup', this.onPointerUp);
    this.overlay.addEventListener('pointercancel', this.onPointerUp);
    // 键盘微调挂在 document 上：即使导出弹窗打开、焦点在按钮/body，方向键仍能调整选区；
    // 焦点在输入框/下拉/可编辑区域时不拦截，保证文件名等正常输入。
    document.addEventListener('keydown', this.onKeyDown);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.render());
      this.resizeObserver.observe(this.img);
    }
    window.addEventListener('resize', this.render);
    this.render();
  }

  getRect(): CropRect {
    return { ...this.rect };
  }

  setRect(next: CropRect): void {
    this.rect = clampRect(next);
    this.render();
    this.emit();
  }

  /** 图片加载完成 / 容器尺寸变化后重算选框像素位置。 */
  refresh(): void {
    this.render();
  }

  destroy(): void {
    this.overlay.removeEventListener('pointerdown', this.onPointerDown);
    this.overlay.removeEventListener('pointermove', this.onPointerMove);
    this.overlay.removeEventListener('pointerup', this.onPointerUp);
    this.overlay.removeEventListener('pointercancel', this.onPointerUp);
    document.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('resize', this.render);
    this.resizeObserver?.disconnect();
  }

  private emit(): void {
    this.onChange({ ...this.rect });
  }

  /** 客户端坐标 → 源图像素坐标（按图片实际渲染矩形换算）。 */
  private toSource(event: PointerEvent): { x: number; y: number } {
    const r = this.img.getBoundingClientRect();
    const x = ((event.clientX - r.left) / r.width) * this.img.naturalWidth;
    const y = ((event.clientY - r.top) / r.height) * this.img.naturalHeight;
    return { x: clamp(x, 0, SOURCE_WIDTH), y: clamp(y, 0, SOURCE_HEIGHT) };
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    this.overlay.focus({ preventScroll: true });

    const handleEl = (event.target as HTMLElement).closest<HTMLElement>('[data-handle]');
    const handle = handleEl?.dataset.handle as HandleId | undefined;
    const point = this.toSource(event);

    if (handle) {
      this.drag = {
        mode: handle,
        pointerId: event.pointerId,
        startPoint: point,
        startRect: { ...this.rect },
        rectBeforeCreate: { ...this.rect },
      };
    } else if (event.target === this.box || this.box.contains(event.target as Node)) {
      this.drag = {
        mode: 'move',
        pointerId: event.pointerId,
        startPoint: point,
        startRect: { ...this.rect },
        rectBeforeCreate: { ...this.rect },
      };
    } else {
      // 在遮罩空白处按下：开始框选新选区
      this.drag = {
        mode: 'create',
        pointerId: event.pointerId,
        startPoint: point,
        startRect: { ...this.rect },
        rectBeforeCreate: { ...this.rect },
      };
      this.rect = { x: Math.round(point.x), y: Math.round(point.y), w: 0, h: 0 };
      this.render();
    }
    try {
      this.overlay.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  };

  private onPointerMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const p = this.toSource(event);

    if (drag.mode === 'create') {
      this.rect = normalizeRect(drag.startPoint, p);
    } else if (drag.mode === 'move') {
      const dx = p.x - drag.startPoint.x;
      const dy = p.y - drag.startPoint.y;
      this.rect = clampRect({
        ...drag.startRect,
        x: drag.startRect.x + dx,
        y: drag.startRect.y + dy,
      });
    } else {
      this.rect = this.resizeRect(drag.startRect, drag.mode, p, drag.startPoint);
    }
    this.render();
    this.emit();
  };

  private resizeRect(
    start: CropRect,
    handle: HandleId,
    p: { x: number; y: number },
    p0: { x: number; y: number },
  ): CropRect {
    const edges = EDGES[handle];
    const dx = p.x - p0.x;
    const dy = p.y - p0.y;
    let l = start.x;
    let r = start.x + start.w;
    let t = start.y;
    let b = start.y + start.h;
    if (edges.l) l = clamp(start.x + dx, 0, r - MIN_SIZE);
    if (edges.r) r = clamp(start.x + start.w + dx, l + MIN_SIZE, SOURCE_WIDTH);
    if (edges.t) t = clamp(start.y + dy, 0, b - MIN_SIZE);
    if (edges.b) b = clamp(start.y + start.h + dy, t + MIN_SIZE, SOURCE_HEIGHT);
    return clampRect({ x: l, y: t, w: r - l, h: b - t });
  }

  private onPointerUp = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    try {
      this.overlay.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    if (drag.mode === 'create' && (this.rect.w < MIN_SIZE || this.rect.h < MIN_SIZE)) {
      this.rect = { ...drag.rectBeforeCreate };
    }
    this.drag = null;
    this.render();
    this.emit();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    const step = event.shiftKey ? KEY_STEP * 5 : KEY_STEP;
    let dx = 0;
    let dy = 0;
    switch (event.key) {
      case 'ArrowLeft': dx = -step; break;
      case 'ArrowRight': dx = step; break;
      case 'ArrowUp': dy = -step; break;
      case 'ArrowDown': dy = step; break;
      default: return;
    }
    event.preventDefault();
    this.setRect({ ...this.rect, x: this.rect.x + dx, y: this.rect.y + dy });
  };

  private render = (): void => {
    const rect = this.img.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const scaleX = rect.width / this.img.naturalWidth;
    const scaleY = rect.height / this.img.naturalHeight;
    this.box.style.left = `${this.rect.x * scaleX}px`;
    this.box.style.top = `${this.rect.y * scaleY}px`;
    this.box.style.width = `${this.rect.w * scaleX}px`;
    this.box.style.height = `${this.rect.h * scaleY}px`;
    this.tag.textContent = `${Math.round(this.rect.w)} × ${Math.round(this.rect.h)}`;
  };
}
