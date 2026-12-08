// 测试图规格：生成器与前端/基准脚本共享的唯一事实来源。
// 尺寸刻意取 A4 比例 2480:3508 的整数倍：
//   标准版导出 2480x3508 (A4@300dpi)
//   高清版导出 4960x7016 (A4@600dpi) = 源图原始像素，且正好是标准版的 2 倍。
export const IMAGE_SPEC = {
  file: 'test-rubbing.png',
  metaFile: 'test-rubbing.meta.json',
  width: 4960,
  height: 7016,
  seed: 20261209,
  title: '蜡版印痕 · 固定测试图',
  note: '由 scripts/generate-image.mjs 以固定种子确定性生成，重复运行字节一致。',
};

// 基准对照用的固定选区（源图像素坐标），宽高比与导出预设一致 (2480:3508)。
// cropA = 以 k=1.5 缩放预设比例：3720 x 5262，居中。
export const CROP_A = { x: 620, y: 877, w: 3720, h: 5262 };
// cropB = 另一块选区（偏左上），用于验证选区确实影响导出内容。
export const CROP_B = { x: 900, y: 1200, w: 2728, h: 3859 };

export const SIZE_PRESETS = [
  { id: 'a4-standard', label: '标准版 A4 · 300dpi', width: 2480, height: 3508 },
  { id: 'a4-hd', label: '高清版 A4 · 600dpi', width: 4960, height: 7016 },
];
