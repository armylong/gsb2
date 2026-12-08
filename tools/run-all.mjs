import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, runScenario } from './lib/browser.mjs';
import { withServer, urlKey } from './lib/harness.mjs';
import { normalScenario, directSecondaryScenario } from './lib/scenarios.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samplesDir = path.join(root, 'samples');
const outDir = path.join(root, 'reports');
fs.mkdirSync(outDir, { recursive: true });

const variants = ['ref', 'split'];
const scenarios = [normalScenario, directSecondaryScenario];

const browser = await launchChrome({ headless: true });
console.log(`Chrome: ${await browser.version()}`);

const runs = [];
for (const scenario of scenarios) {
  for (const variant of variants) {
    const distDir = path.join(root, 'dist', variant);
    if (!fs.existsSync(distDir)) {
      throw new Error(`缺少 ${variant} 产物，请先 npm run build`);
    }
    await withServer(distDir, samplesDir, async ({ port, baseUrl }) => {
      const origin = `http://127.0.0.1:${port}`;
      const result = await runScenario({
        browser,
        origin,
        url: `${baseUrl}/`,
        samples: readSamples(),
        phases: scenario.phases,
      });
      // 转化 CDP 原始数据：脚本 URL → chunk 文件名（站点相对路径）。
      const takes = result.takes.map(({ phase, take }) => ({
        phase,
        scripts: take.result
          .map((s) => ({ key: urlKey(s.url, origin), script: s }))
          .filter((s) => s.key && s.key.endsWith('.js')),
      }));
      const payload = {
        scenario: scenario.id,
        scenarioTitle: scenario.title,
        variant,
        chromeVersion: await browser.version(),
        origin,
        loaded: result.loaded,
        requests: result.requests,
        takes,
        states: result.states,
        errors: result.errors,
      };
      runs.push(payload);
      console.log(
        `✓ ${scenario.id} / ${variant}  加载脚本 ${result.loaded.length}  页内错误 ${result.errors.length}`,
      );
      for (const err of result.errors) console.log('   !', err.phase, err.message.slice(0, 160));
    });
  }
}
await browser.close();

fs.writeFileSync(path.join(outDir, 'raw.json'), JSON.stringify({ runs }, null, 2));
console.log(`\n原始数据已写入 reports/raw.json（${runs.length} 轮）`);

function readSamples() {
  return {
    quick: JSON.parse(fs.readFileSync(path.join(samplesDir, 'quick-record.json'), 'utf8')),
    review: JSON.parse(fs.readFileSync(path.join(samplesDir, 'review-records.json'), 'utf8')),
    importCsv: fs.readFileSync(path.join(samplesDir, 'import.csv'), 'utf8'),
  };
}
