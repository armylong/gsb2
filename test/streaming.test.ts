import test from 'node:test';
import assert from 'node:assert/strict';
import { AnnotationParser } from '../src/parser';
import { collectAsync, parseAsync } from '../src/async';
import { DocumentCollector } from '../src/collect';
import type { ParseEvent, PreviewSnapshot } from '../src/types';

function chunked(bytes: Uint8Array, sizes: number[]): AsyncIterable<Uint8Array> {
  return (async function* () {
    let offset = 0;
    let index = 0;
    while (offset < bytes.length) {
      const size = sizes[index % sizes.length] as number;
      yield bytes.subarray(offset, offset + size);
      offset += size;
      index++;
    }
  })();
}

const SAMPLE = Buffer.from(
  `##figure A
@ "first"
revision r1: "one"
##end A
##figure B
@ "second"
revision r2: "two"
##end B
`,
  'utf8',
);

function recordSignature(events: ParseEvent[]): string {
  return JSON.stringify(
    events
      .filter((event) => event.type === 'attribute' || event.type === 'note' || event.type === 'revision')
      .map((event) => {
        const record = event as Extract<ParseEvent, { type: 'attribute' | 'note' | 'revision' }>;
        return [record.type, record.imageNo, record.index, record.text.streamed ? null : record.text.value];
      }),
  );
}

test('parseAsync emits the same events as synchronous parsing', async () => {
  const syncEvents: ParseEvent[] = [];
  const sync = new AnnotationParser({ onEvent: (event) => syncEvents.push(event) });
  sync.write(SAMPLE);
  sync.end();

  const asyncEvents: ParseEvent[] = [];
  const handle = parseAsync(chunked(SAMPLE, [1, 2, 3]), {
    onEvent: (event) => asyncEvents.push(event),
  });
  await handle.done;

  assert.equal(recordSignature(asyncEvents), recordSignature(syncEvents));
  assert.equal(handle.parser.preview().closedSections, 2);
});

test('live preview only ever publishes confirmed records', async () => {
  const previews: PreviewSnapshot[] = [];
  const handle = parseAsync(chunked(SAMPLE, [1]), {
    onPreview: (preview) => {
      previews.push(structuredClone(preview));
    },
  });
  await handle.done;

  // Every preview that reports a section must report a consistent record
  // count for it; counts never decrease as more bytes arrive.
  let lastSection = -1;
  let lastCount = -1;
  for (const preview of previews) {
    if (preview.phase !== 'in-section' || !preview.currentSection) continue;
    const key = preview.currentSection.sectionIndex;
    const count =
      preview.currentSection.attributes +
      preview.currentSection.notes +
      preview.currentSection.revisions;
    if (key === lastSection) {
      assert.ok(count >= lastCount, 'a preview retracted a confirmed record');
    }
    lastSection = key;
    lastCount = count;
  }
  const finalPreview = previews[previews.length - 1];
  assert.ok(finalPreview);
  assert.equal(finalPreview.phase, 'finished');
  assert.equal(finalPreview.closedSections, 2);
  assert.equal(finalPreview.lastClosedSection?.finalRevision?.version, 'r2');
});

test('a preview never exposes half of an unfinished value', () => {
  const full = Buffer.from('##figure A\n@ "作者备注很长的一段文字"\n##end A\n', 'utf8');
  const cut = full.indexOf(Buffer.from('文字', 'utf8')) + 3; // inside the note
  const events: ParseEvent[] = [];
  const parser = new AnnotationParser({ onEvent: (event) => events.push(event) });
  for (let offset = 0; offset < cut; offset += 5) {
    parser.write(full.subarray(offset, Math.min(offset + 5, cut)));
  }
  // No note event yet: the value is still open at the cut point, and the
  // preview only names it as an open segment (no partial text).
  assert.equal(events.filter((event) => event.type === 'note').length, 0);
  const preview = parser.preview();
  assert.equal(preview.currentSection?.openSegment?.kind, 'note');
  assert.equal(preview.currentSection?.notes, 0);
  assert.equal(JSON.stringify(preview).includes('作者'), false);
});

test('late bytes can only complete the open segment, not rewrite earlier ones', async () => {
  const encoder = new TextEncoder();
  const firstHalf = '##figure A\n@ "done"\nrevision r1: "v1"\n';
  const secondHalf = '@ "later"\n##end A\n';
  const events: ParseEvent[] = [];

  const parser = new AnnotationParser({ onEvent: (event) => events.push(event) });
  parser.write(encoder.encode(firstHalf));
  const mid = parser.preview();
  assert.equal(mid.currentSection?.notes, 1);
  assert.equal(mid.currentSection?.revisions, 1);

  parser.write(encoder.encode(secondHalf));
  parser.end();

  const notes = events.filter((event) => event.type === 'note');
  assert.equal(notes.length, 2);
  const [first, second] = notes as Extract<ParseEvent, { type: 'note' }>[];
  assert.ok(first && second);
  assert.equal(first.text.streamed ? null : first.text.value, 'done');
  assert.equal(second.text.streamed ? null : second.text.value, 'later');
  // The earlier record's position is unchanged by the late bytes.
  assert.equal(first.position.byteOffset, 11);
});

test('collectAsync produces the same document as the sync collector', async () => {
  const doc = await collectAsync(chunked(SAMPLE, [7]), { captureDiagnostics: true });
  assert.equal(doc.sections.length, 2);
  assert.deepEqual(
    doc.sections.map((section) => [section.imageNo, section.status, section.finalRevision?.version]),
    [
      ['A', 'closed', 'r1'],
      ['B', 'closed', 'r2'],
    ],
  );
  assert.equal(doc.diagnostics.length, 0);
});

test('DocumentCollector is incremental and reusable with preview()', () => {
  const collector = new DocumentCollector();
  collector.write('##figure A\n@ "x"\n');
  const preview = collector.preview();
  assert.equal(preview.currentSection?.notes, 1);
  collector.write('##end A\n');
  const doc = collector.end();
  assert.equal(doc.sections[0]?.status, 'closed');
  assert.equal(doc.sections[0]?.notes.length, 1);
});

test('onPreview returning false stops reading and still ends cleanly', async () => {
  let chunksRead = 0;
  async function* source(): AsyncIterable<Uint8Array> {
    for (let i = 0; i < 10; i++) {
      chunksRead++;
      yield Buffer.from('##figure A\n##end A\n', 'utf8');
    }
  }
  const handle = parseAsync(source(), {
    onPreview: () => false,
  });
  await handle.done;
  assert.ok(chunksRead <= 1);
  assert.equal(handle.parser.preview().phase, 'finished');
});
