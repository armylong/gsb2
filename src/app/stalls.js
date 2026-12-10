// Two locally reproducible stalls. Both are real work on the main thread, not
// an artificial sleep, so the observer sees the same thing it would on a slow
// machine.
//
// slow-download  a second chunk of rules text is fetched (several KB streamed
//                slowly by the local server) while the record exporter keeps
//                logging. The export is held by the fetch, so the whole batch
//                lands after the fetch completes. Occurs AFTER the page's
//                first rule download.
// slow-execute   no network at all: a synchronous evaluation of the rules
//                blocks the main thread for ~N ms. Lines logged during the
//                block are buffered and flushed when it returns.
//
// The difference the sample wants to make visible: download = time to first
// byte / transfer dominates (long stretch with no JS work), execute = one
// long task with JS work, resource timing flat. The UI reports both.

/** Busy-wait style block that does real arithmetic; roughly `ms` long. */
export function blockFor(ms) {
  const end = performance.now() + ms;
  let acc = 0;
  let i = 0;
  while (performance.now() < end) {
    for (let k = 0; k < 4096; k += 1) {
      const v = (i * 2654435761) % 4096;
      acc += Math.sqrt(v) + (v ^ (i & 255));
      i += 1;
    }
    acc %= 1000003;
  }
  return acc;
}

/**
 * Rule chunk loader. Hits `/stall/rules-<kind>.txt` with a path that the local
 * server streams slowly (see scripts/server.js); the content is genuinely used
 * afterwards, so this is a download stall and not a no-op delay.
 */
export async function fetchSlowRules(kind, { chunkMs = 40, bytes = 48_000 } = {}) {
  const url = `/stall/rules-${kind}.txt?ms=${chunkMs}&bytes=${bytes}&n=${Math.random()}`;
  const t0 = performance.now();
  const res = await fetch(url, { cache: 'no-store' });
  const body = await res.text();
  const t1 = performance.now();
  return { kind, url, t0, t1, durationMs: t1 - t0, text: body };
}

/** Evaluate the downloaded rules synchronously; returns the same shape for both kinds. */
export function evaluateRules(text, { heavyMs = 0 } = {}) {
  const t0 = performance.now();
  const lines = text.split('\n');
  const ruleSet = new Map();
  let acc = 0;
  for (const line of lines) {
    const m = /^rule\s+([A-Za-z_]+)\s*=>\s*(\S+)$/.exec(line.trim());
    if (m) ruleSet.set(m[1], m[2]);
    else acc += line.length;
  }
  if (heavyMs > 0) acc += blockFor(heavyMs);
  const t1 = performance.now();
  return { ruleSet, acc, durationMs: t1 - t0, t0, t1 };
}

/**
 * Stall parameters used by the demo. Both are only *definitions*; nothing is
 * scheduled automatically — the sample reproduces each stall from a button,
 * after the rules were downloaded once, which is what makes the two kinds
 * comparable run to run.
 */
export function defaultStalls({ downloadMs = 3000, executeMs = 2500 } = {}) {
  return [
    {
      kind: 'download',
      label: '慢下载',
      chunkMs: 40,
      bytes: 48_000,
      durationMs: downloadMs,
    },
    {
      kind: 'execute',
      label: '慢执行',
      heavyMs: executeMs,
      durationMs: executeMs,
    },
  ];
}
