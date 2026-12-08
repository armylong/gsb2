import { build } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

for (const variant of ['ref', 'split']) {
  process.env.BUOY_VARIANT = variant;
  process.stdout.write(`\n▶ 构建 ${variant} 版\n`);
  await build({ configFile: path.join(root, 'vite.config.mjs'), root });
}
