import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { listBuildOutputs } from '../shared/plugins';

const scenarioDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scenarioDir, '../..');
const outDir = path.join(repoRoot, 'dist/scenarios/05-env-leak');
const scenarioId = '05-env-leak';

/**
 * 场景 05 · 敏感环境变量误打包
 * 泄漏根因：
 *   场景目录 .env 中把内部密钥写成 VITE_MED_API_KEY / VITE_MED_SIGNING_SECRET /
 *   VITE_LEGACY_INTERNAL_TOKEN / VITE_CLOUD_ACCESS_KEY_ID。
 *   Vite 约定只有 VITE_ 前缀变量会暴露给客户端，并在构建期把
 *   import.meta.env.VITE_XXX 静态替换为字符串字面量
 *   （见 src/config/runtime.ts），于是明文密钥进入压缩后的 JS 静态包。
 * 本场景不生成 sourcemap，使审计焦点集中在敏感配置残留；
 * 审计器会扫描产物密钥特征并回溯到 .env 中的具体变量行。
 */
export default defineConfig({
  root: repoRoot,
  envDir: scenarioDir,
  define: {
    __SCENARIO_ID__: JSON.stringify(scenarioId),
    __SCENARIO_TITLE__: JSON.stringify('场景 05 · 敏感环境变量误打包'),
  },
  build: {
    outDir,
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2019',
    chunkSizeWarningLimit: 4000,
  },
  plugins: [listBuildOutputs(outDir)],
});
