/**
 * 真实浏览器网络流量采集：
 * 启动本地场景服务器 + 本机 Chrome（CDP），打开业务页、执行三类可控触发，
 * 并主动在页面上下文里 fetch 审计发现的映射候选地址（这些请求同样经过真实网络栈被 CDP 记录）。
 * 输出 NetworkCapture 供 network-audit 与堆栈校验复用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, navigateAndWait, type ChromeSession, type CdpMessage } from './chrome-cdp';
import { startDistServer, type RunningServer } from './local-server';
import type { NetworkCapture, NetworkRequestRecord } from '../types';
import type { ScenarioMeta } from '../../scenarios/registry';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else out.push(full);
  }
  return out;
}

function lowerHeaders(headers: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = String(v);
  return out;
}

class NetworkCollector {
  readonly records = new Map<string, NetworkRequestRecord>();

  attach(session: ChromeSession): void {
    session.onEvent((msg: CdpMessage) => {
      void this.handle(session, msg);
    });
  }

  private async handle(session: ChromeSession, msg: CdpMessage): Promise<void> {
    const params = (msg.params ?? {}) as {
      requestId?: string;
      request?: { url?: string; method?: string; headers?: Record<string, unknown> };
      response?: { status?: number; headers?: Record<string, unknown>; mimeType?: string; url?: string };
    };
    const id = params.requestId;
    if (!id) return;

    if (msg.method === 'Network.requestWillBeSent' && params.request) {
      this.records.set(id, {
        requestId: id,
        url: params.request.url ?? '',
        method: params.request.method ?? 'GET',
        requestHeaders: lowerHeaders(params.request.headers),
        responseHeaders: {},
      });
    } else if (msg.method === 'Network.responseReceived' && params.response) {
      const rec = this.records.get(id);
      if (!rec) return;
      rec.status = params.response.status;
      rec.responseHeaders = lowerHeaders(params.response.headers);
      rec.mimeType = params.response.mimeType;
    } else if (msg.method === 'Network.loadingFinished') {
      const rec = this.records.get(id);
      if (!rec) return;
      const looksLikeBody = /\.(js|mjs|map|css|json|html?|txt)(\?|$)/i.test(rec.url) || /javascript|json|css|html|text\//i.test(rec.mimeType ?? '');
      if (!looksLikeBody) return;
      try {
        const bodyResult = await session.send<{ body: string; base64Encoded?: boolean }>('Network.getResponseBody', {
          requestId: id,
        });
        rec.body = bodyResult.base64Encoded ? Buffer.from(bodyResult.body, 'base64').toString('utf8') : bodyResult.body;
        if (rec.body.length > 2_000_000) {
          rec.body = rec.body.slice(0, 2_000_000);
          rec.bodyTruncated = true;
        }
      } catch {
        /* 某些响应体无法通过 CDP 取回（如重定向/缓存），忽略 */
      }
    }
  }
}

interface TriggerResult {
  kind: string;
  message: string;
  stack: string;
}

/** 从已记录的响应头与脚本体中收集映射候选 URL */
export function collectMapCandidateUrls(records: NetworkRequestRecord[]): string[] {
  const candidates = new Set<string>();
  for (const rec of records) {
    for (const headerName of ['sourcemap', 'x-sourcemap', 'source-map']) {
      const value = rec.responseHeaders[headerName];
      if (value && !value.startsWith('data:')) {
        try {
          candidates.add(new URL(value, rec.url).toString());
        } catch {
          /* ignore */
        }
      }
    }
    if (rec.url.endsWith('.map') || /\.map\?/i.test(rec.url)) candidates.add(rec.url);
    if (rec.body && /\/\/[#@]\s*sourceMappingURL=/.test(rec.body)) {
      const re = /\/\/[#@]\s*sourceMappingURL=([^\r\n'"]+)/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(rec.body)) !== null) {
        const target = match[1].trim();
        if (target.startsWith('data:')) continue;
        try {
          candidates.add(new URL(target, rec.url).toString());
        } catch {
          /* ignore */
        }
      }
    }
  }
  return [...candidates];
}

export async function captureNetwork(meta: ScenarioMeta): Promise<NetworkCapture> {
  const startedAt = Date.now();
  const distDir = path.join(repoRoot, meta.distDir);
  // 优先使用场景登记端口（便于人工对照）；被占用时回退到随机端口
  let server: RunningServer;
  try {
    server = await startDistServer({
      distDir,
      port: meta.port,
      profile: meta.serverProfile,
      scenarioId: meta.id,
      quiet: true,
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    server = await startDistServer({
      distDir,
      port: 0,
      profile: meta.serverProfile,
      scenarioId: meta.id,
      quiet: true,
    });
  }
  const chrome = await launchChrome();
  const collector = new NetworkCollector();
  collector.attach(chrome);

  let browserVersion = '';
  try {
    const version = await fetch(`http://127.0.0.1:${chrome.port}/json/version`).then((r) => r.json()).catch(() => null) as
      | { Browser?: string }
      | null;
    browserVersion = version?.Browser ?? 'Chrome';
  } catch {
    browserVersion = 'Chrome';
  }

  try {
    await navigateAndWait(chrome, `${server.url}/#/diagnosis`);

    // 等待应用就绪
    const readyDeadline = Date.now() + 10000;
    while (Date.now() < readyDeadline) {
      const ready = await chrome.evaluate<boolean>("document.documentElement.dataset.appReady === '1'", false).catch(() => false);
      if (ready) break;
      await sleep(150);
    }

    const scenarioBadge = await chrome.evaluate<string | null>("window.__medAftersales?.getScenarioId?.() ?? null", false).catch(() => null);

    // 依次点击页面上真实的「可控触发」按钮（走完整事件链路），
    // 再从浏览器错误捕获中心读取对应压缩堆栈。
    const CODE_BY_KIND: Record<'diagnose' | 'render' | 'async', string> = {
      diagnose: 'MED-DIAG-001',
      render: 'MED-RENDER-002',
      async: 'MED-ASYNC-002',
    };
    const capturedStacks: TriggerResult[] = [];
    for (const kind of ['diagnose', 'render', 'async'] as const) {
      const clicked = await chrome.evaluate<boolean>(
        `(() => {
          const btn = document.querySelector('[data-trigger="${kind}"]');
          if (!btn) return false;
          btn.scrollIntoView({ block: 'center' });
          btn.click();
          return true;
        })()`,
        false,
      );
      if (!clicked) throw new Error(`页面上找不到可控触发按钮 [data-trigger="${kind}"]`);
      // 轮询等待该触发对应的目标错误入栈（异步链路含一次本地 mock 请求）
      const code = CODE_BY_KIND[kind];
      let entry: { message: string; stack: string } | undefined;
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        await sleep(200);
        const entries = await chrome.evaluate<Array<{ message: string; stack: string }>>(
          'window.__medAftersales.getCaptured()',
          false,
        );
        entry = entries.find((e) => e.message.includes(code));
        if (entry) break;
        entry = entries[0];
      }
      if (!entry) throw new Error(`点击 ${kind} 触发按钮后未捕获到错误`);
      capturedStacks.push({ kind, message: entry.message, stack: entry.stack });
    }

    // 主动经真实浏览器拉取两类映射候选：
    //  a) 从响应头/脚本体中发现的引用；
    //  b) 产物目录中存在的全部 .map（含未被页面引用的依赖残留 map，验证其 HTTP 可达性）。
    const referencedCandidates = collectMapCandidateUrls([...collector.records.values()]);
    const artifactMapUrls = listFilesRecursive(distDir)
      .filter((f) => f.endsWith('.map'))
      .map((f) => `${server.url}/${path.relative(distDir, f).split(path.sep).join('/')}`);
    const candidateUrls = [...new Set([...referencedCandidates, ...artifactMapUrls])];
    for (const candidate of candidateUrls) {
      await chrome
        .evaluate(
          `(async () => {
            try {
              const r = await fetch(${JSON.stringify(candidate)}, { cache: 'no-store' });
              await r.text();
              return { status: r.status };
            } catch (e) { return { error: String(e) }; }
          })()`,
          true,
        )
        .catch(() => undefined);
      await sleep(120);
    }
    await sleep(600); // 等待 loadingFinished 与响应体取回

    return {
      url: server.url,
      requests: [...collector.records.values()],
      capturedStacks,
      scenarioBadge: scenarioBadge ?? undefined,
      browser: browserVersion,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    await chrome.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}
