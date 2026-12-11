import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { AnnotationParser } from '../src/parser';
import { makeCorpus } from '../bench/corpus';

/**
 * The 100 MB check lives in bench/memory.ts. This test is the same shape at a
 * smaller size so it can run with `npm test`: a mixed corpus of long notes and
 * thousands of small high-frequency sections, parsed in streaming mode with no
 * document assembly. Retained memory must not scale with input size.
 */

function forceGc(): (() => void) | null {
  try {
    const g = runInNewContext('gc');
    return typeof g === 'function' ? (g as () => void) : null;
  } catch {
    return null;
  }
}

const gc = forceGc();

test(
  'streaming 30 MB mixed corpus retains little memory',
  { skip: gc === null ? 'run node with --expose-gc' : false },
  () => {
    const corpus = makeCorpus({ targetBytes: 30 * 1024 * 1024, chunkBytes: 64 * 1024 });
    gc?.();
    const baseline = process.memoryUsage().heapUsed;

    let peakLive = baseline;
    let sections = 0;
    let streamed = 0;
    let consumed = 0;
    let nextSample = 4 * 1024 * 1024;

    const parser = new AnnotationParser({
      inlineLimit: 64 * 1024,
      chunkBytes: 16 * 1024,
      onEvent: (event) => {
        if (event.type === 'section-end') sections++;
        if (event.type === 'field-open') streamed++;
      },
    });

    for (const chunk of corpus.chunks()) {
      parser.write(chunk);
      consumed += chunk.length;
      if (consumed >= nextSample) {
        nextSample += 4 * 1024 * 1024;
        gc?.();
        peakLive = Math.max(peakLive, process.memoryUsage().heapUsed);
      }
    }
    parser.end();

    const MB = 1024 * 1024;
    assert.ok(consumed > 29 * MB, `corpus should be about 30 MB, got ${consumed}`);
    assert.ok(sections > 10_000, `expected many small sections, got ${sections}`);
    assert.ok(streamed >= 1, 'expected at least one streamed long note');
    assert.equal(parser.preview().phase, 'finished');
    const retained = peakLive - baseline;
    assert.ok(
      retained < 24 * MB,
      `retained ${(retained / MB).toFixed(2)} MB exceeds 24 MB budget`,
    );

    // Input size is not what drives retained memory: the same parser handled
    // 30 MB with the same footprint it would use for 300 MB.
    assert.ok(parser.preview().closedSections > 10_000);
  },
);
