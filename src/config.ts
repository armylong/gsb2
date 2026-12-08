import type { CropRect, EngineId, SizePreset } from './types';

// 与 scripts/image-spec.mjs 保持一致（生成器/基准脚本使用 .mjs 共享规格）。
export const SOURCE_IMAGE = `${import.meta.env.BASE_URL}test-rubbing.png`;
export const SOURCE_WIDTH = 4960;
export const SOURCE_HEIGHT = 7016;
export const IMAGE_SEED = 20261209;

/** 初始选区：居中、与导出预设同比例（3720x5262），打开页面即可见选框。 */
export const DEFAULT_CROP: CropRect = { x: 620, y: 877, w: 3720, h: 5262 };

/** 两种明确的导出尺寸（A4 比例，高清恰为标准版 2 倍）。 */
export const SIZE_PRESETS: SizePreset[] = [
  { id: 'a4-standard', label: '标准版 A4 · 300dpi', width: 2480, height: 3508 },
  { id: 'a4-hd', label: '高清版 A4 · 600dpi', width: 4960, height: 7016 },
];

export const DEFAULT_FORMAT = 'image/jpeg' as const;
export const DEFAULT_QUALITY = 0.85;

/** URL 参数 ?engine=legacy 复现旧版主线程阻塞；默认 worker 新版。 */
export function getInitialEngine(): EngineId {
  const v = new URLSearchParams(window.location.search).get('engine');
  return v === 'legacy' ? 'legacy' : 'worker';
}

export function formatExtension(format: string): string {
  if (format === 'image/png') return 'png';
  if (format === 'image/webp') return 'webp';
  return 'jpg';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  return (cleaned || 'wax-rubbing').slice(0, 80);
}
