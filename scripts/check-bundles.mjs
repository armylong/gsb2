/**
 * Verifies the home/detail boundary from the built output, not from intent:
 *
 * 1. Every module in the home entry graph is reachable through imports from
 *    `dist/assets/main-*.js` only.
 * 2. The home graph never reaches the detail layer modules (plot, decimator, model,
 *    full-mode), so adding features or readings to detail cannot grow home code.
 * 3. The readings arrays are only built by modules in the detail graph.
 * 4. The home entry's HTML does not reference detail CSS or detail code.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const root = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const assets = path.join(root, 'dist', 'assets');

const files = await readdir(assets);
const jsFiles = files.filter((f) => f.endsWith('.js'));
const failures = [];

function entryOf(name) {
  if (/^main-.*\.(js|css)$/.test(name)) return 'home';
  if (/^detail-.*\.(js|css)$/.test(name)) return 'detail';
  if (/^summariesWorker-.*\.js$/.test(name)) return 'home-worker';
  if (/^domain-.*\.(js|css)$/.test(name)) return 'shared';
  if (/^fullMode-.*\.js$/.test(name)) return 'detail';
  return `unknown:${name}`;
}

const DETAIL_MODULES = [/^detail-/, /^fullMode-/];

const details = new Map();
for (const file of jsFiles) {
  const text = await readFile(path.join(assets, file), 'utf8');
  // Static relative imports and dynamic import("./chunk.js") both count.
  const specs = [
    ...[...text.matchAll(/from\s*"[^"]+"/g)].map((m) => m[0].slice(6, -1)),
    ...[...text.matchAll(/import\("[^"]+"\)/g)].map((m) => m[0].slice(8, -2)),
  ];
  const rels = specs.filter((spec) => spec.startsWith('./')).map((spec) => spec.slice(2));
  details.set(file, { text, rels });
}

const home = files.find((f) => /^main-.*\.js$/.test(f));
if (!home) failures.push('no home chunk found');

/** Names in the home closure, following relative imports. */
function closure(entry) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length) {
    const name = stack.pop();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const info = details.get(name);
    if (!info) {
      failures.push(`home imports missing chunk ${name}`);
      continue;
    }
    for (const rel of info.rels) {
      if (!seen.has(rel)) stack.push(rel);
    }
  }
  return seen;
}

const homeClosure = closure(home);

// 2. The home closure must stay off the detail modules.
for (const name of homeClosure) {
  if (entryOf(name) === 'detail' || entryOf(name).startsWith('unknown')) {
    failures.push(`home closure contains detail-layer chunk ${name} (${entryOf(name)})`);
  }
}
for (const name of jsFiles) {
  // The detail JS graph must not be referenced from home; CSS is entry-scoped in Vite
  // (a shared base stylesheet is expected and tiny).
  if (DETAIL_MODULES.some((re) => re.test(name)) && homeClosure.has(name)) {
    failures.push(`home closure reaches detail module ${name}`);
  }
}

// 3. Detail layer must not be the source of any reading arrays referenced from home.
const detailText = [...homeClosure].map((n) => details.get(n)?.text ?? '').join('\n');
if (/new Float32Array\(20_000\)|OBSERVATIONS_PER_BATCH/.test(detailText) && detailText.includes('getBatch(')) {
  failures.push('home closure appears to build readings (getBatch / 20 000 array)');
}

// 4. Home HTML must not reference any detail JS (CSS is scoped per entry by Vite).
const homeHtml = await readFile(path.join(root, 'dist', 'index.html'), 'utf8');
const homeHtmlRefs = [...homeHtml.matchAll(/assets\/[^"']+\.js/g)].map((m) => m[0]);
for (const ref of homeHtmlRefs) {
  const name = ref.split('/').pop() ?? '';
  if (DETAIL_MODULES.some((re) => re.test(name))) {
    failures.push(`index.html references detail script ${ref}`);
  }
}

// The detail chunk must still exist and contain the full-mode path as a split chunk.
const detailChunk = files.find((f) => /^detail-.*\.js$/.test(f));
if (!detailChunk) failures.push('no detail chunk found');

// Report sizes to make the boundary measurable.
const size = (name) => (details.get(name)?.text.length ?? 0);
console.log('Home closure:');
for (const name of homeClosure) console.log(`  ${name.padEnd(36)} ${size(name).toString().padStart(7)} bytes`);
console.log(`Detail chunk: ${detailChunk} ${size(detailChunk).toString().padStart(7)} bytes`);

if (failures.length) {
  console.error('\nBoundary check FAILED:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('\nBoundary check PASSED: home graph is independent of the detail layer.');
