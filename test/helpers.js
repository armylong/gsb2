'use strict';

/**
 * 测试公共助手：启动本机真实 Chrome、采集每个请求与页面事件。
 * 每个用例使用独立的 browser context，避免缓存与状态串扰。
 */

const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
const path = require('node:path');

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  process.env.CHROME_PATH,
].filter(Boolean);

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173';
const DELAY = Number(process.env.API_DELAY || 500); // 每次 API 响应的模拟延迟
const RESULTS_DIR = path.resolve(__dirname, '..', 'test-results');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chromePath() {
  for (const p of CHROME_CANDIDATES) {
    if (p && fs.existsSync(p)) return p;
  }
  throw new Error('找不到本机 Chrome，请设置 CHROME_PATH 环境变量');
}

let _browser;
async function browser() {
  if (!_browser) {
    _browser = await puppeteer.launch({
      executablePath: chromePath(),
      headless: process.env.HEADED ? false : 'new',
      args: [
        '--no-sandbox',
        '--disable-features=Translate,BackForwardCache',
        '--window-size=1280,900',
      ],
    });
  }
  return _browser;
}

async function closeBrowser() {
  if (_browser) {
    await _browser.close();
    _browser = null;
  }
}

/**
 * 新建一个干净上下文并打开展页。
 * 返回 page 与请求记录器；API 请求会自动带上 ?delay=DELAY。
 */
async function newPage() {
  const b = await browser();
  const context = await b.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1280, height: 900, hasTouch: false });

  const requests = [];
  const responses = [];

  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) {
      requests.push({
        part: url.pathname.split('/').pop().replace('.json', ''),
        url: url.pathname + url.search,
        ts: Date.now(),
      });
    }
  });
  page.on('response', async (res) => {
    const url = new URL(res.url());
    if (url.pathname.startsWith('/api/')) {
      responses.push({
        part: url.pathname.split('/').pop().replace('.json', ''),
        status: res.status(),
        ts: Date.now(),
      });
    }
  });

  // 让所有 API 请求带上统一延迟（通过页面内 fetch 包装，保持测试可复现）
  await page.evaluateOnNewDocument((delay) => {
    const origFetch = window.fetch;
    window.fetch = (input, init) => {
      const u = typeof input === 'string' ? input : input.url;
      if (u.includes('api/parts/') && !u.includes('delay=')) {
        const sep = u.includes('?') ? '&' : '?';
        input = u + sep + 'delay=' + delay;
      }
      return origFetch(input, init);
    };
  }, DELAY);

  await page.goto(BASE + '/', { waitUntil: 'networkidle0' });

  return {
    page,
    context,
    requests,
    responses,
    close: () => context.close(),
  };
}

/** 触屏模拟需要支持触摸的 viewport 与 emulateTouchEvents */
async function newTouchPage() {
  const b = await browser();
  const context = await b.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 414, height: 800, hasTouch: true, isMobile: true });
  await page.emulate({
    viewport: { width: 414, height: 800, hasTouch: true, isMobile: true },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) ' +
      'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    hasTouch: true,
    isMobile: true,
  });

  const requests = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) {
      requests.push({ part: url.pathname.split('/').pop().replace('.json', ''), ts: Date.now() });
    }
  });

  await page.evaluateOnNewDocument((delay) => {
    const origFetch = window.fetch;
    window.fetch = (input, init) => {
      const u = typeof input === 'string' ? input : input.url;
      if (u.includes('api/parts/') && !u.includes('delay=')) {
        const sep = u.includes('?') ? '&' : '?';
        input = u + sep + 'delay=' + delay;
      }
      return origFetch(input, init);
    };
  }, DELAY);

  await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
  return { page, context, requests, close: () => context.close() };
}

async function waitUntilPanelOpen(page, part, timeoutMs = 4000) {
  return page.waitForFunction(
    (p) => window.__exhibit.getActivePart() === p &&
           document.querySelector('[data-role="body"]:not([hidden]) h2') !== null,
    { timeout: timeoutMs },
    part
  );
}

function assert(cond, message) {
  if (!cond) {
    const err = new Error('断言失败: ' + message);
    err.assertion = message;
    throw err;
  }
}

module.exports = {
  BASE,
  DELAY,
  RESULTS_DIR,
  sleep,
  browser,
  closeBrowser,
  newPage,
  newTouchPage,
  waitUntilPanelOpen,
  assert,
};
