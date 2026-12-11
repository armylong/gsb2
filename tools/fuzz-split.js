'use strict';

/**
 * Exhaustive split-invariance check over a corpus of messy inputs.
 *
 * Usage: node tools/fuzz-split.js [--rounds N] [--seed S]
 *
 * For every input it produces the reference event stream from a single
 * contiguous push, then re-runs the same bytes cut at:
 *   - every byte offset (inputs shorter than 4 KiB)
 *   - every offset in steps (longer inputs)
 *   - one-byte-at-a-time
 *   - many random multi-splits
 * and asserts the event streams are identical.
 */

const { createImporter } = require('../src/importer');

const SEEDS = [
  '单号=A-001\n净重=1234.56\n单位=kg\n备注="第一行\n第二行\n"\nEND\n',
  '\n\n\n单号=A-002\n净重=1.234,56\n单位=kg\n备注="带""引号""的\n备注"\nEND\n' +
    '单号=A-003\n净重=1,000.00\n单位=kg\n备注=普通\nEND\n',
  '单号=A-004\r\n净重=2,5\r\n单位=kg\r\n备注="x\r\ny"\r\nEND\r\n',
  '单号：甲\n净重：2.5\n单位：kg\n备注：无\n结束\n',
  '﻿单号=B\n净重=0\n单位=g\n备注=""\nEND',
  'garbage line without separator\nEND\n单号=C\n净重=5\n单位=kg\n备注="unterminated',
  '单号=D\n颜色=red\n净重=1\n净重=2\n净重=3\n单位=kg\nEND\n单号=E\n净重=9\n单位=kg\nEND\n',
  '单号=F\n净重=1\n单位=kg\n备注="a"junk\nEND\n单号=G\n净重=2\n单位=kg\nEND\n',
  'END\nEND\n单号=H\n净重=3\n单位=kg\n备注="  多个\n空行\n\n\n之后  "\nEND\n\n\n',
  '单号=I\n备注="' + '长'.repeat(5000) + '"\n净重=4\n单位=kg\nEND\n',
  '单号=J\n净重=\n单位=\n备注="\n"\nEND\n',
  '单号=K\n净重=-0.000\n单位=kg\n净重=1\nEND\n',
];

function run(chunks, options) {
  const importer = createImporter(options);
  const events = [];
  for (const c of chunks) events.push(...importer.push(c));
  events.push(...importer.end());
  return JSON.stringify(events);
}

function sortedRun(chunks, options) {
  // Size-cap diagnostics and record publishes can interleave differently
  // depending on when a chunk exposes the overrun; their content must still
  // match, so compare as a multiset in that mode.
  const importer = createImporter(options);
  const events = [];
  for (const c of chunks) events.push(...importer.push(c));
  events.push(...importer.end());
  return JSON.stringify(events
    .map((e) => Object.assign({}, e))
    .sort((a, b) => (a.type === b.type ? a.seq - b.seq : a.type.localeCompare(b.type))));
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomCuts(rng, len, maxCuts) {
  const n = 1 + Math.floor(rng() * maxCuts);
  const cuts = new Set();
  for (let i = 0; i < n; i += 1) cuts.add(Math.floor(rng() * (len + 1)));
  const points = [...cuts].sort((a, b) => a - b);
  const parts = [];
  let prev = 0;
  for (const c of points) { parts.push([prev, c]); prev = c; }
  parts.push([prev, len]);
  return parts;
}

function splitBuffer(bytes, parts) {
  return parts.map(([a, b]) => bytes.subarray(a, b));
}

function check(name, text, options, rounds, seed) {
  const bytes = Buffer.from(text, 'utf8');
  const strict = options === null;
  const opts = options || {};
  const reference = strict ? run([bytes], opts) : sortedRun([bytes], opts);
  const compare = strict ? run : sortedRun;
  const rng = mulberry32(seed);
  let checks = 0;

  const step = bytes.length <= 4096 ? 1 : Math.max(1, Math.floor(bytes.length / 2048));
  for (let p = 0; p <= bytes.length; p += step) {
    const got = compare([bytes.subarray(0, p), bytes.subarray(p)], opts);
    if (got !== reference) {
      throw new Error(`${name}: fixed split at ${p} differs`);
    }
    checks += 1;
  }

  const oneByOne = [];
  for (let p = 0; p < bytes.length; p += 1) oneByOne.push(bytes.subarray(p, p + 1));
  if (compare(oneByOne, opts) !== reference) throw new Error(`${name}: byte-at-a-time differs`);
  checks += 1;

  for (let k = 0; k < rounds; k += 1) {
    const parts = randomCuts(rng, bytes.length, 24);
    const got = compare(splitBuffer(bytes, parts), opts);
    if (got !== reference) {
      throw new Error(`${name}: random split ${JSON.stringify(parts)} differs`);
    }
    checks += 1;
  }
  return checks;
}

function main() {
  const args = process.argv.slice(2);
  let rounds = 400;
  let seed = 20260101;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--rounds') rounds = Number(args[++i]);
    else if (args[i] === '--seed') seed = Number(args[++i]);
  }

  let total = 0;
  SEEDS.forEach((text, idx) => {
    total += check(`seed[${idx}]`, text, null, rounds, seed + idx * 7919);
  });

  // Size-cap mode, compared as a multiset because the overrun diagnostic can
  // legitimately be published before or after the record that follows it.
  SEEDS.forEach((text, idx) => {
    total += check(`cap-seed[${idx}]`, text,
      { maxLineBytes: 300, maxRecordBytes: 300 }, Math.floor(rounds / 4), seed + idx * 104729);
  });

  console.log(`split-invariance OK: ${total} comparisons over ${SEEDS.length} inputs`);
}

main();
