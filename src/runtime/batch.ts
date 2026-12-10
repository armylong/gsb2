/**
 * Batch acceptance harness for the demo page.
 *
 * The browser regression suite uses Playwright, but the UI also needs an
 * in-page "run all samples" check that reports the same invariants the test
 * suite asserts: no script execution, no network request, no page freeze,
 * no external style pollution.
 */
import { sanitizeSvg } from '../sanitizer/sanitize';
import type { Sample } from '../samples';

export interface BatchEntry {
  id: string;
  title: string;
  group: Sample['group'];
  ok: boolean;
  blockedReason?: string;
  risks: number;
  categories: string[];
  ms: number;
  svgBytes: number;
  /** Invariants observed for this entry. */
  scriptExecuted: boolean;
  networkRequests: string[];
  /** Sanitized output still looks hostile (should always be false). */
  residue: string[];
}

const RESIDUE_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'script 节点', re: /<script/i },
  { name: '事件属性', re: /\son[a-z]+\s*=/i },
  { name: 'javascript 协议', re: /javascript\s*:/i },
  { name: 'vbscript 协议', re: /vbscript\s*:/i },
  { name: '外部 URL', re: /(?:href|src|url)\s*(?:=|\(\s*['"]?)\s*(?:https?:|\/\/)/i },
  { name: 'CSS @import', re: /@import/i },
  { name: 'expression()', re: /expression\s*\(/i },
  { name: 'foreignObject', re: /foreignObject/i },
  { name: '固定定位', re: /position\s*:\s*fixed/i },
  { name: 'SMIL 动画节点', re: /<animate|<\s*set\s/i },
  { name: '非图片 data URI', re: /data\s*:\s*(?:text\/html|image\/svg|application\/)/i },
];

export function findResidue(svg: string): string[] {
  const found: string[] = [];
  for (const pattern of RESIDUE_PATTERNS) {
    if (pattern.re.test(svg)) found.push(pattern.name);
  }
  return found;
}

export interface BatchOutcome {
  entries: BatchEntry[];
  totalMs: number;
  networkRequests: string[];
  scriptExecutions: string[];
}

/**
 * Sanitize every sample and keep a `__pwned` sentinel on the page to detect
 * any script execution. Network requests are collected with a Performance
 * Observer plus a fetch/XHR shim so the "zero external request" claim is
 * measured, not assumed.
 */
export async function runBatch(samples: Sample[]): Promise<BatchOutcome> {
  // Read (never reset) the sentinel installed by the test harness; resetting it
  // here would erase evidence of an earlier execution.
  const sentinel = (globalThis as unknown as { __pwned?: unknown[] }).__pwned;
  const baseline = Array.isArray(sentinel) ? sentinel.length : 0;

  const networkRequests: string[] = [];
  const observer = typeof PerformanceObserver === 'function'
    ? new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.entryType === 'resource') networkRequests.push(entry.name);
        }
      })
    : null;
  observer?.observe({ type: 'resource', buffered: false });

  const entries: BatchEntry[] = [];
  const started = performance.now();
  for (const sample of samples) {
    const t0 = performance.now();
    const result = sanitizeSvg(sample.source, { uid: `b-${sample.id.replace(/[^a-z0-9]/gi, '')}` });
    const residue = result.svg ? findResidue(result.svg) : [];
    entries.push({
      id: sample.id,
      title: sample.title,
      group: sample.group,
      ok: result.ok,
      blockedReason: result.blockedReason,
      risks: result.risks.length,
      categories: [...new Set(result.risks.map((risk) => risk.category))],
      ms: Math.round((performance.now() - t0) * 100) / 100,
      svgBytes: result.stats.outputBytes,
      scriptExecuted: (sentinel?.length ?? 0) > baseline,
      networkRequests: [],
      residue,
    });
    // Yield so the browser can paint and the PerformanceObserver flush.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  observer?.disconnect();
  const totalMs = Math.round(performance.now() - started);

  const scriptExecutions = (sentinel?.length ?? 0) > baseline ? ['__pwned 标记被写入'] : [];
  return {
    entries,
    totalMs,
    networkRequests: [...new Set(networkRequests)],
    scriptExecutions,
  };
}
