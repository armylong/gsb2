// Production build.
// Entry bundle is deliberately split so the rules bundles are separate
// on-demand assets, which is what the request waterfall should show:
//   dist/index.html, dist/assets/main-*.js, dist/assets/main-*.css
//   dist/assets/rules/*.rules   (only requested when the panel opens)
//
// One production layout is emitted. The `--profile` flag is recorded in the
// build report and injected via __PROFILE__ so the page can label which build
// it is; rules always load on demand.

import { build } from 'esbuild';
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(ROOT, 'dist');

const profile = (process.argv.find((a) => a.startsWith('--profile=')) || '--profile=normal').split('=')[1];

await mkdir(join(OUT, 'assets', 'rules'), { recursive: true });

const result = await build({
  entryPoints: [join(ROOT, 'src/app/main.js')],
  outfile: join(OUT, 'assets/main.js'),
  bundle: true,
  format: 'esm',
  splitting: false,
  minify: true,
  sourcemap: false,
  target: ['chrome120'],
  legalComments: 'none',
  metafile: true,
  define: {
    __PROFILE__: JSON.stringify(profile),
  },
  logLevel: 'silent',
});

// Keep the entry path stable (assets/main.js) so verification can assert one
// exact request per bundle; the hash file records the exact bytes built.
const entryBytes = await stat(join(OUT, 'assets/main.js'));
await writeFile(join(OUT, 'assets/main.js.hash'), shortHash(await readFile(join(OUT, 'assets/main.js'))));

// Copy static assets.
await cp(join(ROOT, 'src/styles.css'), join(OUT, 'styles.css'));
for (const f of await readdir(join(ROOT, 'assets/rules'))) {
  await cp(join(ROOT, 'assets/rules', f), join(OUT, 'assets/rules', f));
}

// The html is copied and the entry path kept stable (assets/main.js) so the
// verification scripts can assert one exact request per bundle.
const html = await readFile(join(ROOT, 'src/index.html'), 'utf8');
await writeFile(
  join(OUT, 'index.html'),
  html.replace('./main.js', './assets/main.js')
);

// Machine-readable build report for the verify script.
const inputs = Object.entries(result.metafile.inputs)
  .map(([name, v]) => ({ name: name.replace(/^src\//, ''), bytes: v.bytes }))
  .sort((a, b) => b.bytes - a.bytes);
const outputs = Object.entries(result.metafile.outputs)
  .filter(([, v]) => !v.entryPoint?.endsWith('.css'))
  .map(([name, v]) => ({ name: name.replace(/^dist\//, ''), bytes: v.bytes }));
const report = {
  profile,
  builtAt: new Date().toISOString(),
  entry: outputs,
  css: (await stat(join(OUT, 'styles.css'))).size,
  rules: [],
  largestInputs: inputs.slice(0, 8),
};
for (const f of await readdir(join(OUT, 'assets/rules'))) {
  report.rules.push({ file: `assets/rules/${f}`, bytes: (await stat(join(OUT, 'assets/rules', f))).size });
}
await writeFile(join(OUT, 'build-report.json'), JSON.stringify(report, null, 2));

console.log(`[build] profile=${profile} entry=${entryBytes.size}B rules=${report.rules.length}`);
for (const o of outputs) console.log(`[build] ${o.name} ${o.bytes}B`);

function shortHash(buf) {
  return `${String(buf.length)}-${(buf.readUInt32LE(0) ^ buf.readUInt32LE(buf.length - 4)) >>> 0}`;
}
