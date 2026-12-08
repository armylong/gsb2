// 构建期夹具：生成「有明确归属」和「无人引用」两类文件。
//  - src/gen/* 会被页面源码 import，进入 Vite 依赖图（manifest 可见）
//  - public/gen/* 不被任何入口引用，只原样拷进 dist，用来验证
//    「静态目录里没访问到的文件变大，首屏门槛仍通过」
//
// FAIL=1 时生成膨胀版首页夹具，配合 check/budgets.fail.json 制造失败例。
//
// 填充内容用确定性 PRNG 生成伪随机字符串：重复字符会被 gzip 压到几乎为 0，
// 随机内容 gzip 压不动，压缩后大小才接近真实业务代码的传输成本。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failMode = process.env.FAIL === '1';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function randomText(kb, seed) {
  const rand = mulberry32(seed);
  const total = kb * 1024;
  const parts = [];
  let acc = '';
  for (let i = 0; i < total; i++) {
    acc += ALPHABET[Math.floor(rand() * ALPHABET.length)];
    if (acc.length >= 1024) {
      parts.push(acc);
      acc = '';
    }
  }
  if (acc) parts.push(acc);
  return parts.join('');
}

function pad(varName, kb, seed) {
  // globalThis 赋值制造运行时副作用，压缩器无法 tree-shake 整个模块
  const literal = JSON.stringify(randomText(kb, seed));
  return [
    `// 自动生成，勿手改（mode=${failMode ? 'fail' : 'normal'}，var=${varName}）`,
    `var ${varName}_FILL = ${literal};`,
    `globalThis.__${varName}__ = (globalThis.__${varName}__ || '') + ${varName}_FILL;`,
    `export var ${varName}_size = ${varName}_FILL.length;`,
    '',
  ].join('\n');
}

function write(rel, content) {
  const abs = resolve(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  console.log(`generated ${rel} (${(content.length / 1024).toFixed(1)} KB)`);
}

// 1) 首页专属模块：只被 home.js 静态引用，应只出现在 /home 闭包
write('src/gen/home-extra.js', pad('homeExtra', failMode ? 140 : 60, 101));

// 2) 工具页专属模块：只被 tools.js 引用，点进工具页才算增量
write('src/gen/tools-extra-1.js', pad('toolsExtra1', 28, 202));
write('src/gen/tools-extra-2.js', pad('toolsExtra2', 22, 303));

// 3) public 孤儿文件：不进依赖图，任何访问路径都加载不到
write('public/gen/orphan-1.js', `// orphan-1，无人引用（随机文本）\n${randomText(failMode ? 200 : 80, 404)}`, );
write('public/gen/orphan-2.js', `// orphan-2，无人引用（随机文本）\n${randomText(40, 505)}`);
write('public/gen/route-orphan.js', `// route-orphan，无人引用（随机文本）\n${randomText(30, 606)}`);
write(
  'public/gen/orphan-data.json',
  JSON.stringify({ note: '无人引用的数据文件，变大也不该影响首屏预算', blob: randomText(20, 707) }),
);
