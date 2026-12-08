/** 构建期由 tools/build.mjs 注入的常量（esbuild define） */
export const CORE_URL =
  typeof __WQ_CORE_URL__ !== 'undefined' ? __WQ_CORE_URL__ : 'assets/chunk.js';
export const VARIANT =
  typeof __WQ_VARIANT__ !== 'undefined' ? __WQ_VARIANT__ : 'legacy';
