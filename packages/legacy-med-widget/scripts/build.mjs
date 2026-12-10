/**
 * 构建 @med/legacy-widget 的产物与 source map。
 * 关键：构建后改写 map.sources 为构建机绝对路径，
 * 精确复现真实事故中「第三方依赖 map 残留并暴露本机绝对路径」的签名。
 * 该脚本只使用仓库内已安装的 esbuild，离线运行。
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');
const srcEntry = path.join(pkgDir, 'src', 'widget.ts');
const outDir = path.join(pkgDir, 'dist');
const outFile = path.join(outDir, 'legacy-widget.js');
const mapFile = `${outFile}.map`;

fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [srcEntry],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2019'],
  sourcemap: true,
  minify: false,
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'info',
});

// 生成与 JS 相邻的 .d.ts，供主工程类型检查
fs.writeFileSync(
  path.join(outDir, 'legacy-widget.d.ts'),
  `export interface LegacySerialParts {
  vendor: string;
  model: string;
  batch: string;
  sequence: string;
  normalized: string;
}
export declare function formatLegacySerial(raw: string): string;
export declare function parseLegacySerial(raw: string): LegacySerialParts;
export declare const LEGACY_WIDGET_VERSION: string;
`,
);

// 复现泄漏签名：把 map 中的 sources 改写为构建机绝对路径（保留 sourcesContent）
const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
map.sources = [path.join(pkgDir, 'src', 'widget.ts')];
map.sourceRoot = '';
fs.writeFileSync(mapFile, `${JSON.stringify(map, null, 2)}\n`);

console.log(`[legacy-widget] built ${path.relative(process.cwd(), outFile)}`);
console.log(`[legacy-widget] source map sources -> ${map.sources[0]}`);
