// Unit tests for the pure parts: subtitle parsing/validation and cue selection.
// Run with: npm test   (node --test tests/unit/)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSubtitleDocument, SubtitleError } from '../../public/js/subtitles.js';
import { activeCuesAt, primaryCueAt, captionCheck, findCue, overlaps } from '../../public/js/misc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const loadJson = (rel) => JSON.parse(readFileSync(path.join(root, rel), 'utf8'));

test('parses a shipped subtitle file and keeps its cues', () => {
  const doc = parseSubtitleDocument(loadJson('data/subtitles/cloudline/zh.json'), {
    courseId: 'cloudline',
    lang: 'zh',
  });
  assert.equal(doc.lang, 'zh');
  assert.equal(doc.label, '中文（简体）');
  assert.ok(doc.cues.length >= 4);
  for (const cue of doc.cues) {
    assert.ok(cue.start >= 0);
    assert.ok(cue.end > cue.start);
    assert.ok(cue.text.length > 0);
  }
  // The fixture deliberately has overlapping time ranges.
  assert.ok(doc.cues.some((c) => c.overlapsPrev), 'expected overlapping cues in the fixture');
});

test('rejects a file for another language', () => {
  const doc = loadJson('data/subtitles/cloudline/en.json');
  assert.throws(
    () => parseSubtitleDocument(doc, { courseId: 'cloudline', lang: 'zh' }),
    (err) => err instanceof SubtitleError && /not "zh"/.test(err.message),
  );
});

test('rejects malformed documents', () => {
  assert.throws(() => parseSubtitleDocument(null, { courseId: 'x', lang: 'zh' }), SubtitleError);
  assert.throws(() => parseSubtitleDocument({ cues: [] }, { courseId: 'x', lang: 'zh' }), SubtitleError);
  assert.throws(() => parseSubtitleDocument({ cues: [{ start: 3, end: 2, text: 'x' }] }, { courseId: 'x', lang: 'zh' }), SubtitleError);
});

test('drops unusable cues but keeps the rest', () => {
  const doc = parseSubtitleDocument(
    { lang: 'zh', cues: [
      { start: 0, end: 1, text: 'good' },
      { start: 0.5, end: 0.6, text: '' },
      { start: 'NaN', end: 2, text: 'bad' },
      { start: 2, end: 3, text: '  good two  ' },
    ] },
    { courseId: 'x', lang: 'zh' },
  );
  assert.equal(doc.cues.length, 2);
  assert.equal(doc.dropped, 2);
  assert.equal(doc.cues[1].text, 'good two');
});

test('cue boundaries are half-open and overlaps show both lines', () => {
  const cues = [
    { id: 'a', start: 1, end: 3, text: 'A' },
    { id: 'b', start: 2.5, end: 4, text: 'B' },
  ];
  assert.deepEqual(activeCuesAt(cues, 0.9).map((c) => c.id), []);
  assert.deepEqual(activeCuesAt(cues, 1).map((c) => c.id), ['a']);
  assert.deepEqual(activeCuesAt(cues, 2.75).map((c) => c.id), ['a', 'b']);
  assert.deepEqual(activeCuesAt(cues, 3).map((c) => c.id), ['b']);
  assert.deepEqual(activeCuesAt(cues, 4).map((c) => c.id), []);
  assert.equal(primaryCueAt(cues, 2.75).id, 'b');
  assert.equal(primaryCueAt(cues, 3.5).id, 'b');
  assert.equal(primaryCueAt(cues, 0.5), null);
  assert.equal(findCue(cues, 'a').text, 'A');
  assert.equal(overlaps(cues[0], cues[1]), true);
});

test('captionCheck only reports correct when the selected language is installed', () => {
  const cues = [{ id: 'a', start: 1, end: 3, text: 'A' }];
  const ok = captionCheck({ cues, t: 1.5, activeLang: 'ja', desiredLang: 'ja' });
  assert.equal(ok.shouldBeVisible, true);
  const stale = captionCheck({ cues, t: 1.5, activeLang: 'zh', desiredLang: 'ja' });
  assert.equal(stale.shouldBeVisible, false);
  const gap = captionCheck({ cues, t: 3.2, activeLang: 'ja', desiredLang: 'ja' });
  assert.equal(gap.shouldBeVisible, false);
});

test('every shipped subtitle file is valid and labelled with its language', () => {
  const manifest = loadJson('data/courses.json');
  for (const course of manifest.courses) {
    for (const lang of course.languages) {
      const doc = parseSubtitleDocument(
        loadJson(`data/subtitles/${course.id}/${lang.code}.json`),
        { courseId: course.id, lang: lang.code },
      );
      assert.ok(doc.cues.length > 0, `${course.id}/${lang.code} should have cues`);
    }
  }
});

test('the overlapping segments are large enough to observe', () => {
  const doc = parseSubtitleDocument(loadJson('data/subtitles/cloudline/zh.json'), { courseId: 'cloudline', lang: 'zh' });
  const overlapsList = doc.cues.filter((c) => c.overlapsPrev);
  assert.ok(overlapsList.length >= 2, 'expected at least two overlaps');
  const minOverlap = Math.min(...overlapsList.map((c, i) => {
    const prev = doc.cues[doc.cues.indexOf(c) - 1];
    return prev.end - c.start;
  }));
  assert.ok(minOverlap >= 0.15, `overlap should be visible on a 12 fps clip, got ${minOverlap}s`);
});
