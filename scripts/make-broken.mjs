/*
 * make-broken.mjs —— 生成「故意损坏的发布样例」 samples/broken-release/
 *
 * 它先用同一套源码、以档案站子目录基线 /archive/flora/ 正常构建，
 * 然后只注入一类经典故障：分类页按需加载器把懒加载脚本写成了
 * 站点根绝对路径 "/assets/js/*.js"，没有拼接挂载前缀。
 *
 * 现象与任务中的真实事故一致：首页、分类页及其首屏资源全部正常；
 * 一点「查看图解 / 测量工具」，浏览器就向 http://host:port/assets/js/...
 * 发请求，而样例只挂载在 /archive/flora/ 下 → 404 → 功能面板报错。
 *
 * 检查器 scripts/check.mjs 会在真实浏览器里复现并把这条错误路径
 * 写进 reports/broken-diagnosis.md。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite } from './build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'samples', 'broken-release');

const MUTATIONS = [
  {
    feature: 'diagram',
    resource: 'assets/js/diagram.js',
    from: "url = asset('assets/js/diagram.js');",
    to: "url = '/assets/js/diagram.js';",
    why: '图解按需脚本被硬编码为站点根绝对路径，丢失 /archive/flora/ 挂载前缀'
  },
  {
    feature: 'measure',
    resource: 'assets/js/measure.js',
    from: "url = asset('assets/js/measure.js');",
    to: "url = '/assets/js/measure.js';",
    why: '测量工具按需脚本被硬编码为站点根绝对路径，丢失 /archive/flora/ 挂载前缀'
  }
];

export function makeBrokenSample() {
  const built = buildSite({ base: '/archive/flora/', outDir: OUT_DIR });

  const appPath = path.join(OUT_DIR, 'assets', 'js', 'app.js');
  let appSrc = fs.readFileSync(appPath, 'utf8');
  const applied = [];
  for (const m of MUTATIONS) {
    if (!appSrc.includes(m.from)) {
      throw new Error(`故障注入失败：在构建产物 app.js 中找不到预期代码片段：${m.from}`);
    }
    if (appSrc.includes(m.to)) {
      throw new Error('故障注入失败：目标替换结果已存在，避免重复注入');
    }
    appSrc = appSrc.replace(m.from, m.to);
    applied.push(m);
  }
  fs.writeFileSync(appPath, appSrc, 'utf8');

  const injection = {
    sampleId: 'broken-release',
    intendedMount: '/archive/flora/',
    originNote: '由同一源码以 base=/archive/flora/ 构建后注入路径故障',
    injectedFile: 'assets/js/app.js',
    mutations: applied.map(({ feature, resource, from, to, why }) => ({
      feature,
      resource,
      codeBefore: from,
      codeAfter: to,
      wrongRequestPath: `/${resource}`,
      correctRequestPath: `/archive/flora/${resource}`,
      why
    }))
  };
  fs.writeFileSync(path.join(OUT_DIR, 'FAULT-INJECTION.json'), JSON.stringify(injection, null, 2) + '\n', 'utf8');

  fs.writeFileSync(
    path.join(OUT_DIR, 'BROKEN-WHAT-IS-WRONG.md'),
    `# 故意损坏的发布样例（勿用于交付）\n\n` +
      `本目录是检查器的「反面教材」：与好版本使用**同一套源码**，先按档案站子目录\n` +
      `基线 \`/archive/flora/\` 构建，再在 \`assets/js/app.js\` 中把两个按需加载地址\n` +
      `从基路径解析 \`asset('assets/js/...')\` 改成了硬编码根绝对路径 \`'/assets/js/...'\`。\n\n` +
      `## 复现\n\n` +
      `\`\`\`bash\nnpm run serve:broken\n# 浏览器打开 http://127.0.0.1:8790/archive/flora/categories/fern/\n# 点击「查看图解」→ 请求 http://127.0.0.1:8790/assets/js/diagram.js → 404\n\`\`\`\n\n` +
      `## 期望的正确地址\n\n` +
      `- 错误：\`http://<host>:<port>/assets/js/diagram.js\`\n` +
      `- 正确：\`http://<host>:<port>/archive/flora/assets/js/diagram.js\`\n\n` +
      `完整证据链由 \`npm run verify\` 生成到 \`reports/broken-diagnosis.md\`。\n`
  );

  return { outDir: OUT_DIR, base: built.base, mutations: injection.mutations };
}

function main() {
  const result = makeBrokenSample();
  console.log(`[broken] 损坏样例已生成 → ${path.relative(ROOT, result.outDir)}（挂载基线 ${result.base}，注入 ${result.mutations.length} 处路径故障）`);
}

if (import.meta.url === `file://${process.argv[1]}` || path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main();
}
