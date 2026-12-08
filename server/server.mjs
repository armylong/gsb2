/**
 * 水清工具站 · 本地复现服务器（零运行时依赖，Node 22）
 *
 * 职责：
 *   - 托管两份生产包：/legacy/* -> builds/legacy，/improved/* -> builds/improved
 *   - 托管资源请求面板：/panel/* -> panel/，门户页 / -> server/portal.html
 *   - 慢请求 API：/api/wq/analysis|compare|samples（按 delay-config 注入延迟，broken 样本返回 500）
 *   - 采集产物：/api/trace/:build、/api/manifest/:build、/api/delay-config
 *   - 实时 CDP 桥：/api/cdp/targets、/api/cdp/stream（SSE）
 *
 * 启动：npm start  （或 node server/server.mjs）  默认端口 8090，可用 PORT 覆盖。
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLES, buildAnalysis, buildCompare } from './wq-data.mjs';
import { attachCdpStream } from './cdp-bridge.mjs';
import { cdpGetJson } from '../tools/lib/cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = JSON.parse(await readFile(path.join(ROOT, 'server', 'delay-config.json'), 'utf8'));
const DELAY_SCALE = Number(process.env.WQ_DELAY_SCALE || '1') || 1;
const DEFAULT_PORT = Number(process.env.PORT || 8090);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function matchDelay(pathname) {
  for (const rule of CONFIG.rules) {
    if (new RegExp(rule.pattern).test(pathname)) {
      const jitter = rule.jitterMs ? Math.random() * rule.jitterMs : 0;
      return { role: rule.role, label: rule.label, ms: Math.round((rule.delayMs + jitter) * DELAY_SCALE) };
    }
  }
  return null;
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function serveStatic(res, urlPath, fsDir, { cacheImmutableAssets = false } = {}) {
  // 防路径穿越
  const rel = decodeURIComponent(urlPath.replace(/^\/+/, ''));
  let filePath = path.resolve(fsDir, rel);
  if (filePath !== fsDir && !filePath.startsWith(fsDir + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  try {
    const st = await stat(filePath);
    if (st.isDirectory()) filePath = path.join(filePath, 'index.html');
    const data = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    const base = path.basename(filePath);
    if (cacheImmutableAssets && /-[A-Z0-9]{8}\.(js|css)$/.test(base)) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    } else if (ext === '.html') {
      headers['Cache-Control'] = 'no-cache';
    } else if (ext === '.json' || ext === '.map') {
      headers['Cache-Control'] = 'no-cache';
    }
    res.writeHead(200, headers);
    res.end(data);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found: ' + urlPath);
  }
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  // 故障样本只注入它自己的故障延迟，不再叠加通用 analysis 规则延迟
  const isBrokenSample = pathname === '/api/wq/analysis' &&
    url.searchParams.get('sample') === CONFIG.brokenSampleId;
  const rule = matchDelay(pathname);
  const delayMs = isBrokenSample
    ? Math.round((CONFIG.brokenSampleDelayMs || 700) * DELAY_SCALE)
    : (rule ? rule.ms : 0);
  if (delayMs) await sleep(delayMs);
  res.setHeader('X-WQ-Delay-Role', isBrokenSample ? 'broken-sample' : (rule ? rule.role : 'none'));
  res.setHeader('X-WQ-Delay-Ms', String(delayMs));

  try {
    if (pathname === '/api/wq/samples') {
      return sendJson(res, 200, { ok: true, samples: SAMPLES });
    }
    if (pathname === '/api/wq/analysis') {
      const sample = url.searchParams.get('sample') || 'qinghe-01';
      const indicator = url.searchParams.get('indicator') || 'turbidity';
      if (sample === CONFIG.brokenSampleId) {
        return sendJson(res, 500, {
          ok: false,
          error: {
            code: 'UPSTREAM_SAMPLE_SOURCE_OFFLINE',
            message: '采样数据服务暂时不可用（演练故障样本 broken）',
            sampleId: sample,
            retriable: true
          }
        });
      }
      const data = buildAnalysis(sample, indicator);
      return sendJson(res, 200, data);
    }
    if (pathname === '/api/wq/compare') {
      const a = url.searchParams.get('a') || 'qinghe-01';
      const b = url.searchParams.get('b') || 'reservoir-02';
      return sendJson(res, 200, buildCompare(a, b));
    }
    if (pathname === '/api/delay-config') {
      return sendJson(res, 200, { scale: DELAY_SCALE, rules: CONFIG.rules, brokenSampleId: CONFIG.brokenSampleId });
    }
    return sendJson(res, 404, { ok: false, error: { message: 'unknown api: ' + pathname } });
  } catch (err) {
    return sendJson(res, err.status || 500, err.body || { ok: false, error: { message: err.message || String(err) } });
  }
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;

    try {
      if (p === '/api/health') {
        return sendJson(res, 200, {
          ok: true, name: 'wq-resource-panel-server',
          port: DEFAULT_PORT, delayScale: DELAY_SCALE,
          builds: ['legacy', 'improved'],
          cdpPort: Number(process.env.WQ_CDP_PORT || 9222)
        });
      }

      if (p.startsWith('/api/wq/') || p === '/api/delay-config') {
        return await handleApi(req, res, url);
      }

      if (p.startsWith('/api/trace/')) {
        const build = p.slice('/api/trace/'.length);
        if (!['legacy', 'improved'].includes(build)) return sendJson(res, 400, { ok: false, error: { message: 'build 必须是 legacy 或 improved' } });
        const file = path.join(ROOT, 'traces', build + '.json');
        try {
          const data = await readFile(file);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(data);
        } catch {
          return sendJson(res, 404, {
            ok: false,
            error: { message: `traces/${build}.json 不存在，请先运行 npm run repro 用真实 Chrome 采集` }
          });
        }
      }

      if (p.startsWith('/api/manifest/')) {
        const build = p.slice('/api/manifest/'.length);
        const file = path.join(ROOT, 'builds', build, 'manifest.json');
        try {
          const data = await readFile(file);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(data);
        } catch {
          return sendJson(res, 404, { ok: false, error: { message: `builds/${build}/manifest.json 不存在，请先 npm run build` } });
        }
      }

      if (p === '/api/cdp/targets') {
        try {
          const targets = await cdpGetJson(`http://127.0.0.1:${process.env.WQ_CDP_PORT || 9222}/json`);
          return sendJson(res, 200, { ok: true, targets });
        } catch (e) {
          return sendJson(res, 503, { ok: false, error: { message: '未发现 Chrome CDP（先运行 npm run live 或 npm run repro）' } });
        }
      }

      if (p === '/api/cdp/stream') {
        return attachCdpStream(req, res);
      }

      if (p === '/favicon.ico') {
        res.writeHead(204); return res.end();
      }

      // 门户页
      if (p === '/' || p === '/portal' || p === '/portal.html') {
        return serveStatic(res, 'portal.html', path.join(ROOT, 'server'));
      }

      // 面板
      if (p === '/panel' || p === '/panel/') {
        res.writeHead(302, { Location: '/panel/index.html' }); return res.end();
      }
      if (p.startsWith('/panel/')) {
        return await serveStatic(res, p.slice('/panel/'.length), path.join(ROOT, 'panel'));
      }

      // 复现截图证据（repro 产出的 screenshots/）
      if (p.startsWith('/screenshots/')) {
        return await serveStatic(res, p.slice('/screenshots/'.length), path.join(ROOT, 'screenshots'));
      }

      // 两份构建产物
      if (p === '/legacy') { res.writeHead(302, { Location: '/legacy/' }); return res.end(); }
      if (p === '/improved') { res.writeHead(302, { Location: '/improved/' }); return res.end(); }
      if (p.startsWith('/legacy/')) {
        const delay = matchDelay(p.slice('/legacy/'.length)) || matchDelay(p);
        if (delay && /assets\//.test(p)) await sleep(Math.min(delay.ms, 4000));
        return await serveStatic(res, p.slice('/legacy/'.length), path.join(ROOT, 'builds', 'legacy'), { cacheImmutableAssets: true });
      }
      if (p.startsWith('/improved/')) {
        const delay = matchDelay(p.slice('/improved/'.length)) || matchDelay(p);
        if (delay && /assets\//.test(p)) await sleep(Math.min(delay.ms, 4000));
        return await serveStatic(res, p.slice('/improved/'.length), path.join(ROOT, 'builds', 'improved'), { cacheImmutableAssets: true });
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found: ' + p + '\n可用入口：/  /panel/  /legacy/  /improved/');
    } catch (err) {
      console.error('[server]', err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: { message: err.message || String(err) } });
      else res.end();
    }
  });
}

// 直接运行时监听；被 repro/live  import 时只导出 createServer
if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createServer();
  server.listen(DEFAULT_PORT, '127.0.0.1', () => {
    console.log('');
    console.log('  水清工具站 + 资源请求详情面板已启动');
    console.log('  ────────────────────────────────────────────────');
    console.log(`  门户        http://127.0.0.1:${DEFAULT_PORT}/`);
    console.log(`  请求面板    http://127.0.0.1:${DEFAULT_PORT}/panel/`);
    console.log(`  串联构建    http://127.0.0.1:${DEFAULT_PORT}/legacy/explain/turbidity.html`);
    console.log(`  改进产物    http://127.0.0.1:${DEFAULT_PORT}/improved/explain/turbidity.html`);
    console.log(`  延迟缩放    WQ_DELAY_SCALE=${DELAY_SCALE}（测试可调小）`);
    console.log('  实时跟随    另开终端运行 npm run live 启动真实 Chrome');
    console.log('');
  });
}

export { ROOT, DEFAULT_PORT };
