// 引擎二：真实 Chrome 访问（puppeteer-core 驱动系统 Chrome，不下载 Chromium）。
// 每条路由用全新 BrowserContext（冷缓存）打开，记录首屏实际请求；
// 然后在同一页面里点交互按钮，记录新增请求 —— 共用资源因为命中缓存
// 不会再次发起，天然实现「同一条访问只记一次」。
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';

const CANDIDATE_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export function resolveChrome() {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  return CANDIDATE_PATHS.find((p) => existsSync(p)) || null;
}

// 把完整 URL 收成相对产物路径
function toRel(url, origin) {
  if (!url.startsWith(origin)) return null;
  let path = url.slice(origin.length).split('?')[0].split('#')[0];
  if (path === '/' || path === '') path = '/index.html';
  return path.slice(1);
}

const INITIATOR_LABEL = {
  parser: 'HTML 解析',
  script: '脚本 import/fetch',
  link: 'link 预加载',
  preload: 'link 预加载',
};

export async function analyzeChrome(origin, routes, interactions, { timeoutMs = 15000 } = {}) {
  const executablePath = resolveChrome();
  if (!executablePath) {
    throw new Error(
      '找不到系统 Chrome，请设置环境变量 CHROME_PATH 指向可执行文件（macOS 通常在 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome）',
    );
  }

  const browser = await puppeteer.launch({
    executablePath,
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const result = {};
  try {
    for (const route of routes) {
      // 全新 context = 冷缓存，保证首屏统计不被其他路由污染
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const seen = new Map(); // rel -> { transfer, raw, initiator, cached }

      await page.setRequestInterception(true);
      page.on('request', (req) => {
        // 放行即可；监听 response 才是为了拿到真实响应
        req.continue().catch(() => {});
      });
      page.on('response', async (resp) => {
        const rel = toRel(resp.url(), origin);
        if (!rel) return; // 跨域（遥测之类）不计入产物预算
        const req = resp.request();
        const status = resp.status();
        if (status >= 400) return;
        let buf;
        try {
          buf = await resp.buffer();
        } catch {
          return;
        }
        // fromDiskCache / fromMemoryCache 为 true 时不会重新走网络
        const fromCache = resp.fromCache();
        const h = resp.headers();
        // 优先用服务器给的真实传输字节；缓存命中或头缺失时退回解压大小
        const wire = Number(h['x-transfer-bytes']);
        const uncompressed = Number(h['x-uncompressed-bytes']) || buf.length;
        seen.set(rel, {
          transfer: fromCache ? 0 : Number.isFinite(wire) && wire > 0 ? wire : buf.length,
          raw: uncompressed,
          initiator: INITIATOR_LABEL[req.initiator().type] || req.initiator().type || 'unknown',
          cached: fromCache,
          status,
        });
      });

      // 打开 hash 路由：先加载 / 再改 hash，等价于真实用户访问
      await page.goto(`${origin}/#${route.path}`, { waitUntil: 'networkidle0', timeout: timeoutMs });
      // networkidle0 后再等一拍，确保异步 chunk 与渲染都落定
      await new Promise((r) => setTimeout(r, 300));
      const firstScreen = [...seen.keys()];
      const firstScreenDetail = Object.fromEntries(seen);

      // 交互：同一个页面上下文里点击，缓存里已有的资源不会重发
      const interactionHits = [];
      const wanted = interactions.filter((i) => i.route === route.id);
      for (const inter of wanted) {
        const before = new Set(seen.keys());
        const clicked = await page.evaluate((selector) => {
          const el = document.querySelector(selector);
          if (!el) return false;
          el.click();
          return true;
        }, inter.clickSelector);
        if (!clicked) {
          interactionHits.push({ ...inter, error: `页面上找不到选择器 ${inter.clickSelector}` });
          continue;
        }
        await new Promise((r) => setTimeout(r, 800));
        const added = [...seen.keys()].filter((f) => !before.has(f));
        interactionHits.push({ ...inter, files: added });
      }

      result[route.id] = {
        firstScreen,
        firstScreenDetail,
        interaction: interactionHits.flatMap((h) => h.files || []),
        interactionErrors: interactionHits.filter((h) => h.error),
        introducers: Object.fromEntries(
          [...seen.entries()].map(([rel, info]) => [
            rel,
            [`Chrome 观测：${info.initiator}${info.cached ? '（缓存命中，零传输）' : ''}`],
          ]),
        ),
      };

      await context.close();
    }
  } finally {
    await browser.close();
  }
  return result;
}
