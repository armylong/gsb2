// Framework-free, lazily loaded rule explanations.
//
// The page starts with an empty explanation panel. Clicking "打开规则" fetches a
// (chunked) bundle. Switching the example swaps in a second bundle, also
// fetched on demand. Nothing here is bundled into the entry chunk: the build
// emits them as separate assets so the production build's requests can be
// compared against the dev server's.
//
// Bundle format, deliberately plain text so it can be streamed and split:
//   # example: irrigation
//   ## title 灌溉联动
//   ## body ...multi-line...
//   ## case: openBeforeHeat 展开应先于降温
//   ## note ...

export const EXAMPLES = [
  { id: 'irrigation', title: '灌溉联动', chunk: 'rules-irrigation' },
  { id: 'vent', title: '通风与遮阳互锁', chunk: 'rules-vent' },
  { id: 'night', title: '夜间收起', chunk: 'rules-night' },
];

export function parseRules(text) {
  const out = { id: null, title: '', body: '', cases: [] };
  const lines = text.split('\n');
  let mode = null;
  let buf = [];
  let currentCase = null;
  const flush = () => {
    if (mode === 'body') out.body = buf.join('\n').trim();
    else if (mode === 'title') out.title = buf.join('\n').trim();
    else if (mode === 'case' && currentCase) currentCase.body = buf.join('\n').trim();
    else if (mode === 'note') out.note = buf.join('\n').trim();
    buf = [];
  };
  for (const raw of lines) {
    const line = raw.replace(/\r/g, '');
    if (line.startsWith('# example:')) { flush(); out.id = line.slice('# example:'.length).trim(); mode = null; continue; }
    if (line.startsWith('## title')) { flush(); mode = 'title'; continue; }
    if (line.startsWith('## body')) { flush(); mode = 'body'; continue; }
    if (line.startsWith('## note')) { flush(); mode = 'note'; continue; }
    const cm = /^## case:?\s*(\S*)\s*(.*)$/.exec(line);
    if (cm) {
      flush();
      currentCase = { id: cm[1] || `case${out.cases.length + 1}`, title: cm[2].trim(), body: '' };
      out.cases.push(currentCase);
      mode = 'case';
      continue;
    }
    if (line.startsWith('#') && !line.startsWith('##')) continue;
    buf.push(line);
  }
  flush();
  return out;
}

/**
 * Rules loader with optional local slowdown knobs, used both by the page and by
 * the verify harness.
 *  - `chunkDelayMs`: pause between streamed chunks (slow download)
 *  - `evalMs`: extra synchronous work when evaluating (slow execute)
 */
export class RulesLoader {
  constructor({ requests = null, chunkDelayMs = 0, evalMs = 0 } = {}) {
    this.cache = new Map();
    this.requests = requests; // optional sink for request records
    this.chunkDelayMs = chunkDelayMs;
    this.evalMs = evalMs;
    this.opens = 0;
  }

  async load(exampleId, fetcher = fetch, { chunkDelayMs = this.chunkDelayMs, evalMs = this.evalMs } = {}) {
    const meta = EXAMPLES.find((e) => e.id === exampleId);
    if (!meta) throw new Error(`unknown example ${exampleId}`);
    // Cached means cached: only the first open pays anything. Re-opening or
    // switching back to an already loaded example must stay instant.
    if (this.cache.has(meta.chunk)) return this.cache.get(meta.chunk);
    const url = `/assets/rules/${meta.chunk}.rules`;
    const t0 = performance.now();
    const res = await fetcher(url, { cache: 'no-store' });
    let text;
    if (chunkDelayMs > 0 && res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let acc = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        await sleep(chunkDelayMs);
      }
      text = acc + dec.decode();
    } else {
      text = await res.text();
    }
    const t1 = performance.now();
    const parsed = parseRules(text);
    const t2 = performance.now();
    if (evalMs > 0) await sleep(evalMs);
    const t3 = performance.now();
    const record = {
      exampleId,
      url,
      status: res.status,
      bytes: text.length,
      downloadMs: t1 - t0,
      parseMs: t2 - t1,
      evalMs,
      totalMs: t3 - t0,
      chunkDelayMs,
    };
    if (this.requests) this.requests.push(record);
    this.cache.set(meta.chunk, { meta, parsed, record });
    this.opens += 1;
    return this.cache.get(meta.chunk);
  }

  get loadedIds() {
    return [...this.cache.values()].map((v) => v.meta.id);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
