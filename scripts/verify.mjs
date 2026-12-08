// 可重复的验收：不依赖浏览器也能核对的产物事实 + 回退链事实。
// 浏览器实测（冷开/切换/回切）另见 scripts/measure.mjs，结果在 artifacts/measurements.json。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(root, 'artifacts/manifest.json');
const measurementsPath = path.join(root, 'artifacts/measurements.json');

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
}

function readManifest() {
  if (!fs.existsSync(manifestPath)) throw new Error('缺少 artifacts/manifest.json，先运行 npm run build');
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

async function fallbackFacts() {
  const { createResolver, USED_KEYS, DEFAULT_LANG } = await import(
    `file://${path.join(root, 'src/lib/i18n.js')}`
  );
  const zh = (await import(`file://${path.join(root, 'src/packs/zh-CN.js')}`)).default;
  const en = (await import(`file://${path.join(root, 'src/packs/en-US.js')}`)).default;
  const packs = new Map([
    ['zh-CN', zh],
    ['en-US', en],
  ]);

  const enResolver = createResolver('en-US', packs, USED_KEYS);
  // 触发全部键的解析，模拟一页渲染。
  for (const key of USED_KEYS) enResolver.resolve(key, { count: 1, lang: 'en-US', currency: 'USD', digits: 3, category: 'other', source: 'zh-CN', key });
  const enFallbacks = enResolver.fallbackEntries();

  const zhResolver = createResolver('zh-CN', packs, USED_KEYS);
  for (const key of USED_KEYS) zhResolver.resolve(key, { count: 1, lang: 'zh-CN', currency: 'CNY', digits: 2, category: 'other', source: 'zh-CN', key });
  const zhFallbacks = zhResolver.fallbackEntries();

  return {
    defaultLang: DEFAULT_LANG,
    enFallbackKeys: enFallbacks.map((entry) => entry.key),
    enFallbackSources: enFallbacks.map((entry) => entry.source),
    zhFallbackKeys: zhFallbacks.map((entry) => entry.key),
  };
}

async function main() {
  const manifest = readManifest();
  const byEntry = Object.fromEntries(manifest.entries.map((e) => [`${e.mode}/${e.lang}`, e]));

  // 1) 产物清单：全量入口静态加载 95 份日期语言 + 2 份应用语言包。
  for (const key of ['full/zh-CN', 'full/en-US']) {
    const entry = byEntry[key];
    check(`${key}: 入口存在`, entry);
    check(`${key}: 日期语言 95 份`, entry && entry.dateLocaleFileCount === 95, entry && entry.dateLocaleFileCount);
    const packs = entry && entry.languageFiles.filter((f) => f.kind === 'app-language-pack');
    check(`${key}: 两种应用语言都静态在产物里`, packs && packs.length >= 2, packs && packs.map((p) => p.file));
  }

  // 2) 按语言构建：每个入口静态只带 1 份日期语言、1 份应用语言包。
  for (const key of ['split/zh-CN', 'split/en-US']) {
    const entry = byEntry[key];
    check(`${key}: 入口存在`, entry);
    check(`${key}: 日期语言 1 份`, entry && entry.dateLocaleFileCount === 1, entry && entry.dateLocaleFileCount);
    const packs = entry && entry.languageFiles.filter((f) => f.kind === 'app-language-pack');
    check(`${key}: 应用语言包 1 份`, packs && packs.length === 1, packs && packs.map((p) => p.file));
  }

  // 3) 按语言构建里另一语言的文件确实存在（作为动态 chunk），但不在静态闭包里。
  const splitZh = byEntry['split/zh-CN'];
  const otherPackExists = fs
    .readdirSync(path.join(root, 'dist/split/zh-CN/assets'))
    .some((name) => /^lang-pack-en-US-/.test(name));
  check('split/zh-CN: en-US 语言包作为独立文件产出', otherPackExists);
  check(
    'split/zh-CN: en-US 语言包不在静态闭包',
    splitZh && !splitZh.staticFiles.some((f) => f.file.includes('lang-pack-en-US')),
    splitZh && splitZh.staticFiles.map((f) => f.file),
  );

  // 4) 回退链：en-US 缺三条，取自默认语言 zh-CN；zh-CN 无回退。
  const facts = await fallbackFacts();
  check('默认语言是 zh-CN', facts.defaultLang === 'zh-CN', facts.defaultLang);
  check('en-US 回退键恰为 3 个', facts.enFallbackKeys.length === 3, facts.enFallbackKeys);
  check(
    'en-US 回退来源均为 zh-CN',
    facts.enFallbackSources.every((s) => s === 'zh-CN'),
    facts.enFallbackSources,
  );
  check('zh-CN 无回退', facts.zhFallbackKeys.length === 0, facts.zhFallbackKeys);

  // 5) 浏览器实测（如果跑过 npm run measure）：全量切换 0 个请求，按语言切换恰取 2 个文件。
  if (fs.existsSync(measurementsPath)) {
    const measured = JSON.parse(fs.readFileSync(measurementsPath, 'utf8'));
    for (const entry of measured.entries) {
      const key = `${entry.mode}/${entry.lang}`;
      if (entry.mode === 'full') {
        check(`${key}: 冷开拖入 95 份日期语言`, entry.phases.cold.dateLocaleFileCount === 95, entry.phases.cold.dateLocaleFileCount);
        check(`${key}: 切换语言不发请求`, entry.phases.switch.requestCount === 0, entry.phases.switch.requestCount);
        check(`${key}: 回切语言不发请求`, entry.phases.switchBack.requestCount === 0, entry.phases.switchBack.requestCount);
      } else {
        check(`${key}: 冷开只带 1 份日期语言`, entry.phases.cold.dateLocaleFileCount === 1, entry.phases.cold.dateLocaleFileCount);
        check(`${key}: 切换语言只取 2 个文件`, entry.phases.switch.requestCount === 2, entry.phases.switch.files);
        check(`${key}: 回切不再请求`, entry.phases.switchBack.requestCount === 0, entry.phases.switchBack.requestCount);
      }
      const expectedFallbacks = entry.lang === 'en-US' ? 3 : 0;
      check(`${key}: 冷开回退记录 ${expectedFallbacks} 条`, entry.coldFace.fallbacks.length === expectedFallbacks, entry.coldFace.fallbacks);
      check(`${key}: 回切后回退记录 ${expectedFallbacks} 条`, entry.switchBackFace.fallbacks.length === expectedFallbacks, entry.switchBackFace.fallbacks);
    }
    const readability = measured.readability['split/zh-CN'];
    check('split/zh-CN: 切换中旧页仍可读', readability && readability.oldPageStillReadable, readability);

    // 切换币种只做展示：两种语言下价签上的原始金额必须相同。
    const amounts = new Set(measured.entries.map((entry) => entry.coldFace.amount));
    check('两种语言下原始金额一致（币种只展示）', amounts.size === 1, [...amounts]);
    const zhPrice = measured.entries.find((e) => e.lang === 'zh-CN')?.coldFace.price;
    const enPrice = measured.entries.find((e) => e.lang === 'en-US')?.coldFace.price;
    check('中文页按 CNY 两位小数展示', zhPrice === '¥0.47', zhPrice);
    check('英文页按 USD 三位小数展示', enPrice === '$0.468', enPrice);
  }

  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  ← ${JSON.stringify(c.detail)}`}`);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
