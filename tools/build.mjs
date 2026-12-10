#!/usr/bin/env node
/**
 * Build the two production entries from one shared source.
 *
 *   demo/src/page.html      one template, rendered twice
 *   demo/src/assets/**      shared bytes, copied identically into both entries
 *   demo/src/entries/<plan>/entry.js   entry-specific behaviour
 *   demo/src/entries/eager/extra/**    modules only plan A loads
 *
 * Output:
 *   demo/eager/**     plan A - everything preloaded
 *   demo/priority/**  plan B - key figure first, detail on demand
 *   demo/build-manifest.json  sha256 of every emitted file, per entry
 *
 * The two entries differ only in <link> hints and the entry script; the
 * visible document, styles, images and data are byte-identical.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'demo', 'src');

const ENTRY_NAMES = {
  eager: { prefix: '/eager/', label: 'eager' },
  priority: { prefix: '/priority/', label: 'priority' },
};

const EAGER_EXTRA_MODULES = [
  'guide-motion.js',
  'guide-gallery.js',
  'guide-analytics.js',
];

function hintsFor(plan) {
  if (plan === 'eager') {
    // Everything the page could ever need, all at high priority.
    const lines = [
      '<link rel="preload" as="image" fetchpriority="high" href="/eager/assets/img/hero-hires.webp">',
      '<link rel="preload" as="image" fetchpriority="high" href="/eager/assets/img/support-dawn.webp">',
      '<link rel="preload" as="image" fetchpriority="high" href="/eager/assets/img/support-trail.webp">',
      '<link rel="preload" as="image" fetchpriority="high" href="/eager/assets/img/support-camp.webp">',
      '<link rel="preload" as="image" fetchpriority="high" href="/eager/assets/img/support-wind.webp">',
      '<link rel="preload" as="fetch" crossorigin fetchpriority="high" href="/eager/assets/data/constellation-catalog.json">',
    ];
    for (const mod of EAGER_EXTRA_MODULES) {
      lines.push(`<link rel="preload" as="script" fetchpriority="high" href="/eager/assets/js/extra/${mod}">`);
    }
    return lines.join('\n');
  }
  // Plan B hints only what the next screenful needs, and only at low priority.
  return [
    '<link rel="preload" as="image" fetchpriority="high" href="/priority/assets/img/hero-poster.webp">',
    '<link rel="preload" as="image" fetchpriority="low" href="/priority/assets/img/support-dawn.webp">',
    '<link rel="preload" as="image" fetchpriority="low" href="/priority/assets/img/support-trail.webp">',
  ].join('\n');
}

function posterHintFor(plan) {
  // The key figure itself never gets a hint in plan A - it is discovered late
  // and quietly, while the secondary bundle is already ahead of it.
  return 'fetchpriority="high"';
}

async function copyTree(from, to) {
  const out = [];
  const entries = await fsp.readdir(from, { withFileTypes: true });
  await fsp.mkdir(to, { recursive: true });
  for (const entry of entries) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await copyTree(src, dst)));
    } else {
      await fsp.copyFile(src, dst);
      out.push(dst);
    }
  }
  return out;
}

async function sha256(file) {
  const buf = await fsp.readFile(file);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function buildEntry(plan) {
  const { prefix } = ENTRY_NAMES[plan];
  const assetBase = prefix.replace(/\/$/, '');
  const outDir = path.join(ROOT, 'demo', plan);
  await fsp.rm(outDir, { recursive: true, force: true });
  await fsp.mkdir(path.join(outDir, 'assets', 'js'), { recursive: true });

  // Shared bytes.
  const imgFiles = await copyTree(path.join(SRC, 'assets', 'img'), path.join(outDir, 'assets', 'img'));
  const dataFiles = await copyTree(path.join(SRC, 'assets', 'data'), path.join(outDir, 'assets', 'data'));
  await fsp.copyFile(path.join(SRC, 'styles.css'), path.join(outDir, 'assets', 'styles.css'));
  await fsp.copyFile(path.join(SRC, 'assets', 'js', 'guide-core.js'), path.join(outDir, 'assets', 'js', 'guide-core.js'));

  // Entry behaviour.
  await fsp.copyFile(
    path.join(SRC, 'entries', plan, 'entry.js'),
    path.join(outDir, 'assets', 'js', 'entry.js'),
  );

  // Plan A's extra modules.
  const extras = [];
  if (plan === 'eager') {
    const extraDir = path.join(outDir, 'assets', 'js', 'extra');
    await fsp.mkdir(extraDir, { recursive: true });
    for (const mod of EAGER_EXTRA_MODULES) {
      await fsp.copyFile(path.join(SRC, 'entries', 'eager', 'extra', mod), path.join(extraDir, mod));
      extras.push(`assets/js/extra/${mod}`);
    }
  }

  // Render the one template.
  const template = await fsp.readFile(path.join(SRC, 'page.html'), 'utf8');
  const html = template
    .replaceAll('__PREFIX__', assetBase)
    .replace('__HINTS__', hintsFor(plan))
    .replace('__POSTER_HINT__', posterHintFor(plan))
    .replace('__ENTRY__', plan);
  await fsp.writeFile(path.join(outDir, 'index.html'), html, 'utf8');

  const emitted = [
    'index.html',
    'assets/styles.css',
    'assets/js/guide-core.js',
    'assets/js/entry.js',
    ...extras,
    ...imgFiles.map((f) => path.relative(outDir, f)),
    ...dataFiles.map((f) => path.relative(outDir, f)),
  ];

  const manifest = {};
  for (const rel of emitted) {
    manifest[rel] = await sha256(path.join(outDir, rel));
  }
  return manifest;
}

async function main() {
  const manifest = {};
  for (const plan of Object.keys(ENTRY_NAMES)) {
    manifest[plan] = await buildEntry(plan);
    const files = Object.keys(manifest[plan]);
    console.log(`built demo/${plan}: ${files.length} files`);
  }

  // Prove the shared surface really is shared.
  const shared = Object.keys(manifest.eager).filter(
    (rel) => manifest.priority[rel] && manifest.eager[rel] === manifest.priority[rel],
  );
  const sharedBytes = shared.filter((rel) => rel !== 'index.html').length;

  const out = {
    builtAt: new Date().toISOString(),
    entries: Object.keys(ENTRY_NAMES),
    sharedAssets: sharedBytes,
    indexHtmlIdentical: manifest.eager['index.html'] === manifest.priority['index.html'],
    sha256: manifest,
  };
  await fsp.mkdir(path.join(ROOT, 'demo'), { recursive: true });
  await fsp.writeFile(
    path.join(ROOT, 'demo', 'build-manifest.json'),
    JSON.stringify(out, null, 2),
    'utf8',
  );
  console.log(`shared assets across entries: ${sharedBytes} byte-identical files`);
  console.log(`index.html identical: ${out.indexHtmlIdentical} (expected false: head hints differ)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
