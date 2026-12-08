// 生成浏览器使用的两份热图数据：
//   web/data/thermal-display.i16 —— 基础彩图/温标重映射用的显示精度场（Int16, 0.1°C）
//   web/data/thermal-field.f32   —— 仅在开启局部取样时才动态加载的全精度场（Float32, °C）
//   web/data/thermal-meta.json   —— 维度、种子、极值与校验信息
// 重新运行 `npm run gen-data` 产物应逐字节一致（无时间戳写入）。
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildField, argmaxIndex, argminIndex, W, H, SEED } from './field-model.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'web', 'data');
mkdirSync(dataDir, { recursive: true });

const model = buildField();

// 显示层：Int16 小端，单位 0.1°C（与模型同序）
const i16 = new Int16Array(W * H);
for (let i = 0; i < model.length; i++) {
  const v = Math.round(model[i] * 10);
  i16[i] = Math.max(-32768, Math.min(32767, v));
}
const i16Buf = Buffer.from(i16.buffer, i16.byteOffset, i16.byteLength);
writeFileSync(join(dataDir, 'thermal-display.i16'), i16Buf);

// 取样层：Float32 小端 °C
const f32 = Float32Array.from(model);
const f32Buf = Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
writeFileSync(join(dataDir, 'thermal-field.f32'), f32Buf);

const max = argmaxIndex(f32);
const min = argminIndex(f32);
const sha = (b) => createHash('sha256').update(b).digest('hex');

const meta = {
  name: 'repair-thermal-scene',
  width: W,
  height: H,
  seed: SEED,
  order: 'row-major',
  unit: 'C',
  display: {
    file: 'thermal-display.i16',
    dtype: 'Int16LE',
    scale: 0.1,
    unit: 'degC',
    bytes: i16Buf.length,
    sha256: sha(i16Buf),
  },
  sampling: {
    file: 'thermal-field.f32',
    dtype: 'Float32LE',
    unit: 'degC',
    bytes: f32Buf.length,
    sha256: sha(f32Buf),
  },
  rangeC: {
    min: Number(min.valueC.toFixed(4)),
    max: Number(max.valueC.toFixed(4)),
    minAt: { x: min.x, y: min.y },
    maxAt: { x: max.x, y: max.y },
  },
  generator: 'tools/generate-data.mjs + tools/field-model.mjs',
  reproducible: true,
};
writeFileSync(join(dataDir, 'thermal-meta.json'), JSON.stringify(meta, null, 2) + '\n');

// 自检：读回校验长度与极值
const reread = new Float32Array(readFileSync(join(dataDir, 'thermal-field.f32')).buffer);
if (reread.length !== W * H) throw new Error('f32 length mismatch');
const back = argmaxIndex(reread);
if (back.x !== max.x || back.y !== max.y) throw new Error('argmax roundtrip mismatch');

console.log(`data written to ${dataDir}`);
console.log(`  thermal-display.i16  ${i16Buf.length} bytes  sha256 ${meta.display.sha256.slice(0, 16)}…`);
console.log(`  thermal-field.f32   ${f32Buf.length} bytes  sha256 ${meta.sampling.sha256.slice(0, 16)}…`);
console.log(`  range ${meta.rangeC.min.toFixed(2)}°C @(${min.x},${min.y})  ~  ${meta.rangeC.max.toFixed(2)}°C @(${max.x},${max.y})`);
