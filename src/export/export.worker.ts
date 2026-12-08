// 新版导出管线：载入/解码大图、缩放绘制、像素强化、编码全部在 Worker 线程，
// 主线程只接收进度并更新 DOM，因此生成期间页面按键、拖动选区依然即时响应。
import { drawCropToCanvas, enhanceCanvas, sha256Hex } from './pipeline';
import type { WorkerRequest, WorkerResponse } from './protocol';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  createImageBitmap: (image: Blob) => Promise<ImageBitmap>;
};

function post(message: WorkerResponse): void {
  scope.postMessage(message);
}

scope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  if (message.type !== 'run') return;
  const { params, imageUrl } = message;
  const startedAt = performance.now();

  try {
    post({ type: 'progress', progress: 0.02, phase: 'Worker 载入本地测试图' });
    // 与预览页同一张图、同一 URL（浏览器缓存命中）；解码发生在 Worker 线程。
    const imageResponse = await scope.fetch(imageUrl, { cache: 'force-cache' });
    if (!imageResponse.ok) throw new Error(`测试图加载失败：HTTP ${imageResponse.status}`);
    const imageBlob = await imageResponse.blob();
    const bitmap = await scope.createImageBitmap(imageBlob);

    post({ type: 'progress', progress: 0.08, phase: '创建离屏画布并按选区缩放' });
    const canvas = new OffscreenCanvas(params.width, params.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('OffscreenCanvas 2D 上下文不可用');
    drawCropToCanvas(ctx, bitmap, params.crop, params.width, params.height);
    bitmap.close();

    // 分带处理：每带 96 行，带间让出事件循环，进度按带上报。
    await enhanceCanvas(ctx, params.width, params.height, {
      bandRows: 96,
      onProgress: (progress, phase) => post({ type: 'progress', progress, phase }),
    });

    post({ type: 'progress', progress: 0.86, phase: `编码 ${params.format}` });
    const blob = await canvas.convertToBlob({
      type: params.format,
      quality: params.quality,
    });

    post({ type: 'progress', progress: 0.96, phase: '计算校验和' });
    const sha256 = await sha256Hex(blob);

    post({
      type: 'done',
      blob,
      sha256,
      elapsedMs: performance.now() - startedAt,
    });
  } catch (error) {
    post({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
