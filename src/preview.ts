// 预览入口装配：固定测试图 + 选区控制器 + 实时小预览。
// 本模块静态依赖中没有任何 export/ 下的代码；导出面板只在点击按钮时动态 import。
import { CropController } from './crop';
import {
  DEFAULT_CROP,
  SOURCE_HEIGHT,
  SOURCE_WIDTH,
  getInitialEngine,
} from './config';
import type { CropRect, EngineId, WaxAppState } from './types';
import { showToast } from './toast';

const ENGINE_BADGE_TEXT: Record<EngineId, string> = {
  worker: 'Worker 分片管线 · 新版',
  legacy: '主线程同步 · 旧版对照',
};

export function initPreview(): void {
  const appState: WaxAppState = window.__WAX_STATE__;
  const img = document.getElementById('source-img') as HTMLImageElement;
  const overlay = document.getElementById('crop-overlay') as HTMLElement;
  const readout = document.getElementById('crop-readout') as HTMLElement;
  const imageMeta = document.getElementById('image-meta') as HTMLElement;
  const thumb = document.getElementById('crop-preview') as HTMLCanvasElement;
  const thumbMeta = document.getElementById('thumb-meta') as HTMLElement;
  const resetBtn = document.getElementById('btn-reset-crop') as HTMLButtonElement;
  const openExportBtn = document.getElementById('btn-open-export') as HTMLButtonElement;
  const badge = document.getElementById('engine-badge') as HTMLElement;
  const badgeText = document.getElementById('engine-badge-text') as HTMLElement;

  appState.engine = getInitialEngine();
  renderBadge(appState.engine);
  document.addEventListener('wax:engine-change', ((event: CustomEvent<{ engine: EngineId }>) => {
    appState.engine = event.detail.engine;
    renderBadge(event.detail.engine);
  }) as EventListener);

  const thumbCtx = thumb.getContext('2d')!;
  let thumbQueued = false;
  function drawThumbnail(): void {
    thumbQueued = false;
    if (!img.complete || img.naturalWidth === 0) return;
    const crop = appState.crop;
    thumbCtx.clearRect(0, 0, thumb.width, thumb.height);
    thumbCtx.fillStyle = '#1c1813';
    thumbCtx.fillRect(0, 0, thumb.width, thumb.height);
    thumbCtx.imageSmoothingEnabled = true;
    thumbCtx.imageSmoothingQuality = 'high';
    // 与导出相同的映射语义：选区铺满 300x424（对应 2480:3508 预设比例）。
    thumbCtx.drawImage(img, crop.x, crop.y, crop.w, crop.h, 0, 0, thumb.width, thumb.height);
    thumbMeta.textContent = `选区 ${Math.round(crop.w)}×${Math.round(crop.h)} → 预览 ${thumb.width}×${thumb.height}`;
  }
  function scheduleThumbnail(): void {
    if (thumbQueued) return;
    thumbQueued = true;
    requestAnimationFrame(drawThumbnail);
  }

  function updateReadout(crop: CropRect): void {
    readout.textContent = `选区 x=${Math.round(crop.x)} y=${Math.round(crop.y)} · ${Math.round(crop.w)} × ${Math.round(crop.h)} px（原图 ${SOURCE_WIDTH}×${SOURCE_HEIGHT}）`;
  }

  const cropController = new CropController(overlay, img, DEFAULT_CROP, (rect) => {
    appState.crop = rect;
    updateReadout(rect);
    scheduleThumbnail();
  });
  appState.crop = cropController.getRect();
  updateReadout(appState.crop);
  scheduleThumbnail();

  const onImageReady = (): void => {
    appState.image.complete = true;
    appState.image.width = img.naturalWidth || SOURCE_WIDTH;
    appState.image.height = img.naturalHeight || SOURCE_HEIGHT;
    imageMeta.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · 本地固定测试图（可重放）`;
    cropController.refresh();
    scheduleThumbnail();
  };
  if (img.complete && img.naturalWidth > 0) onImageReady();
  else img.addEventListener('load', onImageReady, { once: true });
  img.addEventListener('error', () => {
    imageMeta.textContent = '测试图加载失败，请先运行 npm run gen:image';
    showToast('测试图加载失败：请先运行 npm run gen:image', 'error', 8000);
  });

  resetBtn.addEventListener('click', () => {
    cropController.setRect(DEFAULT_CROP);
    showToast('选区已重置为默认居中区域', 'info', 1800);
  });

  // 导出入口保持独立：点击后才动态加载 export/dialog 及其依赖 chunk。
  openExportBtn.addEventListener('click', async () => {
    if (openExportBtn.disabled) return;
    const originalLabel = openExportBtn.querySelector('.btn-label')?.textContent ?? openExportBtn.textContent;
    openExportBtn.disabled = true;
    openExportBtn.classList.add('is-loading');
    const labelEl = openExportBtn.querySelector('.btn-label');
    if (labelEl) labelEl.textContent = '正在加载导出模块…';
    try {
      const { openExportDialog } = await import('./export/dialog');
      await openExportDialog({ source: img, getCrop: () => cropController.getRect() });
    } catch (error) {
      console.error('[wax] 导出模块加载失败', error);
      showToast(`导出模块加载失败：${error instanceof Error ? error.message : String(error)}`, 'error', 6000);
    } finally {
      openExportBtn.disabled = false;
      openExportBtn.classList.remove('is-loading');
      if (labelEl) labelEl.textContent = originalLabel ?? '保存 / 导出印痕';
    }
  });

  // 基准脚本 / 自动化使用的最小 API（真实点击路径之外的确定性操作入口）。
  window.__WAX__ = {
    version: '1.0.0',
    setCrop(partial) {
      cropController.setRect({ ...cropController.getRect(), ...partial });
    },
    getCrop: () => cropController.getRect(),
    resetCrop: () => cropController.setRect(DEFAULT_CROP),
    openExportDialog: () => {
      openExportBtn.click();
    },
  };

  function renderBadge(engine: EngineId): void {
    badge.dataset.engine = engine;
    badgeText.textContent = ENGINE_BADGE_TEXT[engine];
  }
}
