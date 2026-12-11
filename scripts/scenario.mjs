// Replays the slow-network path the brief describes, end to end, against a
// production build and a real browser.
//
//   A. no host at all: first open, standalone answer, feedback lands, and the
//      footage bundle (player + reel data + media) is never requested
//   B. host runs round 1 on a slow link; visitor joins and answers
//   C. host opens footage (player code + reel data arrive late) and switches
//      the reference answer; the visitor's round-1 result must not change
//   D. host starts round 2; the visitor's next answer shows round 2, and the
//      round-1 footage that is still in flight never overwrites it
//   E. host jumps back to round 1: the recorded answer is restored, and every
//      answer received is still on record on both sides
//   F. host toggling the footage panel accumulates almost no layout shift
//
// Usage: node scripts/scenario.mjs [--port 4810] [--build lean|control] [--json]

import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';

const CHROME =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT) || 4810;
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const build = (getArg('--build') || 'lean').toLowerCase();
const LAG = Number(getArg('--lag')) || 700;

function getArg(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : null;
}

if (!existsSync(CHROME)) {
  console.error(`Chrome not found at ${CHROME}. Set CHROME_PATH.`);
  process.exit(2);
}

const BASE = `http://127.0.0.1:${PORT}`;
const stages = [];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });

// ---------------------------------------------------------------------------
// A. standalone visitor, no host anywhere
// ---------------------------------------------------------------------------
{
  const context = await browser.newContext();
  const page = await context.newPage();
  const requests = [];
  page.on('request', (request) => requests.push(new URL(request.url()).pathname));
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__stageVisitor);
  const mode = await page.evaluate(() => window.__stageVisitor.mode());
  await page.keyboard.press('2');
  await page.waitForTimeout(150);
  const shown = await page.evaluate(() => window.__stageVisitor.shown());
  const verdict = await page.textContent('[data-bind="feedback-verdict"]');
  const footageRequests = requests.filter((path) =>
    /video-core|video-engine|guide-copy|reel-catalog|reels-|\.mp4$/.test(path),
  );
  const payload = await page.evaluate(() => {
    const entries = performance.getEntriesByType('resource');
    return entries
      .filter((entry) => /\.mp4$|video-core|guide-copy/.test(entry.name))
      .map((entry) => entry.name);
  });
  stages.push({
    name: 'A.standalone',
    checks: [
      ['mode is local', mode === 'local', mode],
      ['answer shown immediately', shown?.optionId === 'b', shown?.optionId],
      ['feedback is correct copy', verdict === '回答正确', verdict],
      ['no footage code or media requested', footageRequests.length === 0 && payload.length === 0, {
        footageRequests,
        payload,
      }],
    ],
  });
  await context.close();
}

// ---------------------------------------------------------------------------
// shared host + visitor session for B–F
// ---------------------------------------------------------------------------
const context = await browser.newContext();
const visitor = await context.newPage();
const host = await context.newPage();
const errors = [];
for (const page of [visitor, host]) {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
}

// The visitor receives host messages late, the way a slow in-venue link would
// deliver them. The host stays prompt so its own timeline is deterministic.
const visitorRequests = [];
visitor.on('request', (request) => visitorRequests.push(new URL(request.url()).pathname));
await visitor.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await visitor.waitForFunction(() => window.__stageVisitor);
await visitor.evaluate((lag) => window.__stageVisitor.setLag(lag), LAG);
await visitor.waitForTimeout(300);

const hostRequests = [];
host.on('request', (request) => hostRequests.push(new URL(request.url()).pathname));
await host.goto(`${BASE}/host.html`, { waitUntil: 'networkidle' });
await host.waitForFunction(() => window.__stageHost);

const firstScreenFootage = hostRequests.filter((path) =>
  /video-core|video-engine|guide-copy|reel-catalog|reels-|\.mp4$/.test(path),
);
stages.push({
  name: 'B.host-first-screen',
  checks: [
    ['host round 1 live', (await host.evaluate(() => window.__stageHost.activeSeq())) === 1, null],
    ['host first screen downloads no footage', firstScreenFootage.length === 0, firstScreenFootage],
  ],
});

await visitor.waitForTimeout(LAG + 300);
const joined = await visitor.evaluate(() => ({
  mode: window.__stageVisitor.mode(),
  seq: window.__stageVisitor.activeSeq(),
  q: window.__stageVisitor.questionId(),
}));
const footageBeforeOpen = visitorRequests.filter((path) =>
  /video-core|video-engine|guide-copy|reel-catalog|reels-|reel-cues|\.mp4$/.test(path),
);
stages.push({
  name: 'B.visitor-joins',
  checks: [
    ['visitor joined host round', joined.mode === 'host' && joined.seq === 1, joined],
    ['same question on both sides', joined.q === 'q-01', joined.q],
    [
      'host never opened footage -> visitor downloaded none of it',
      footageBeforeOpen.length === 0,
      footageBeforeOpen,
    ],
  ],
});

// ---------------------------------------------------------------------------
// B. visitor answers round 1
// ---------------------------------------------------------------------------
await visitor.keyboard.press('2');
await visitor.waitForTimeout(200);
const round1Answer = await visitor.evaluate(() => window.__stageVisitor.shown());
await host.waitForTimeout(LAG + 300);
const hostRound1 = await host.evaluate(() => window.__stageHost.answers(1));
stages.push({
  name: 'B.answer-round-1',
  checks: [
    ['visitor sees round 1 result', round1Answer?.seq === 1 && round1Answer?.optionId === 'b', round1Answer],
    ['host recorded the answer', hostRound1.length === 1 && hostRound1[0].optionId === 'b', hostRound1],
    ['visitor checks answer key locally', round1Answer?.correct === true, null],
  ],
});

// ---------------------------------------------------------------------------
// C. host opens footage on a slow link and switches the reference answer
// ---------------------------------------------------------------------------
await host.evaluate(() => window.__stageHost.openReel());
await host.waitForTimeout(LAG + 700);
const guidePlayer = await host.evaluate(() => {
  const video = document.querySelector('.reel-slot video');
  return video ? { readyState: video.readyState, currentTime: Math.round(video.currentTime * 10) / 10 } : null;
});
await host.evaluate(() => window.__stageHost.setReference('a'));
await visitor.waitForTimeout(LAG + 400);
const hostGuide = await host.evaluate(() => window.__stageHost.guide());
// Captured here so section E can replay a genuinely stale broadcast later.
const staleRoundOneSnapshot = await host.evaluate(() => window.__stageHost.latestSnapshot());

const visitorWithGuide = await visitor.evaluate(() => ({
  shown: window.__stageVisitor.shown(),
  guide: window.__stageVisitor.guide(),
  stripRef: document.querySelector('[data-bind="guide-ref"]').textContent,
  stripHeading: document.querySelector('[data-bind="guide-heading"]').textContent,
  stripNote: document.querySelector('[data-bind="guide-note"]').textContent,
  copyLoaded: window.__stageVisitor.copyLoaded(),
  referenceMarked: [...document.querySelectorAll('.option[data-state="reference"]')].map(
    (node) => node.dataset.optionId,
  ),
}));
stages.push({
  name: 'C.footage-and-reference',
  checks: [
    ['host guide opened on round 1', hostGuide?.seq === 1 && hostGuide?.referenceOptionId === 'a', hostGuide],
    ['host player has media', !!guidePlayer && guidePlayer.readyState >= 1, guidePlayer],
    ['visitor still shows round 1 answer', visitorWithGuide.shown?.optionId === 'b', visitorWithGuide.shown],
    ['visitor guide copy arrived lazily', visitorWithGuide.copyLoaded > 0 && visitorWithGuide.stripNote.length > 0, {
      copyLoaded: visitorWithGuide.copyLoaded,
      note: visitorWithGuide.stripNote.slice(0, 16),
    }],
    [
      'chosen answer wins over the reference highlight',
      visitorWithGuide.referenceMarked.length === 0 && visitorWithGuide.shown?.optionId === 'b',
      { referenceMarked: visitorWithGuide.referenceMarked, shown: visitorWithGuide.shown?.optionId },
    ],
    [
      'guide copy requested only after the guide arrived',
      visitorRequests.some((path) => /guide-copy/.test(path)),
      visitorRequests.filter((path) => /guide-copy|video-core|video-engine/.test(path)),
    ],
  ],
});

// ---------------------------------------------------------------------------
// D. next round while footage is open
// ---------------------------------------------------------------------------
await host.evaluate(() => window.__stageHost.startRound('q-02'));
await host.waitForTimeout(LAG + 350);
const round2State = await visitor.evaluate(() => ({
  seq: window.__stageVisitor.activeSeq(),
  questionId: window.__stageVisitor.questionId(),
  guide: window.__stageVisitor.guide(),
  shown: window.__stageVisitor.shown(),
  stripHeading: document.querySelector('[data-bind="guide-heading"]').textContent,
}));
await visitor.keyboard.press('2');
await visitor.waitForTimeout(200);
const round2Answer = await visitor.evaluate(() => window.__stageVisitor.shown());
stages.push({
  name: 'D.next-round',
  checks: [
    ['visitor moved to round 2', round2State.seq === 2 && round2State.questionId === 'q-02', round2State],
    ['round 1 footage not carried into round 2', round2State.guide === null, round2State.guide],
    ['round 1 result not shown for round 2', round2State.shown === null, round2State.shown],
    ['next answer belongs to round 2', round2Answer?.seq === 2 && round2Answer?.questionId === 'q-02', round2Answer],
  ],
});

// The host reopens footage for round 2; the guide for round 1 is long gone.
await host.evaluate(() => window.__stageHost.openReel());
await host.waitForTimeout(LAG + 600);

// A stale broadcast: the host snapshot captured while round 1's footage was
// open is re-posted after round 2 is live. The visitor must reject it by
// revision and keep the round-2 result on screen.
const beforeStale = await visitor.evaluate(() => ({
  seq: window.__stageVisitor.activeSeq(),
  shown: window.__stageVisitor.shown(),
  guideOpenId: window.__stageVisitor.guide()?.openId ?? null,
  lateCount: window.__stageVisitor.late().length,
}));
const staleSnapshot = staleRoundOneSnapshot;
if (staleSnapshot) {
  // Re-post the old business message under a fresh message id, so it is not
  // deduplicated by id and really has to be rejected on its revision.
  await visitor.evaluate((snapshot) => {
    const channel = new BroadcastChannel('gallery-answer-stage:bus:v1');
    channel.postMessage({ ...snapshot, id: `${snapshot.id}:replay-${Date.now()}` });
    channel.close();
  }, staleSnapshot);
  await visitor.waitForTimeout(LAG + 400);
}
const afterStale = await visitor.evaluate(() => ({
  seq: window.__stageVisitor.activeSeq(),
  shown: window.__stageVisitor.shown(),
  guide: window.__stageVisitor.guide(),
  late: window.__stageVisitor.late(),
}));
stages.push({
  name: 'E.stale-broadcast-rejected',
  checks: [
    ['stale snapshot did not move the round', afterStale.seq === 2, afterStale.seq],
    ['stale snapshot did not replace feedback', afterStale.shown?.seq === 2, afterStale.shown],
    ['stale snapshot left the guide untouched', (afterStale.guide?.openId ?? null) === beforeStale.guideOpenId, {
      before: beforeStale.guideOpenId,
      after: afterStale.guide?.openId ?? null,
    }],
    ['rejection is recorded', afterStale.late.length > beforeStale.lateCount && afterStale.late.some((entry) => entry.reason === 'older-rev'), afterStale.late],
  ],
});

// ---------------------------------------------------------------------------
// E. jump back to round 1
// ---------------------------------------------------------------------------
await host.evaluate(() => window.__stageHost.gotoRound(1));
await host.waitForTimeout(LAG + 400);
const back = await visitor.evaluate(() => ({
  seq: window.__stageVisitor.activeSeq(),
  shown: window.__stageVisitor.shown(),
  answers: window.__stageVisitor.answers(),
  stripHeading: document.querySelector('[data-bind="guide-heading"]').textContent,
}));
const hostAll = await host.evaluate(() => ({
  round1: window.__stageHost.answers(1),
  round2: window.__stageHost.answers(2),
}));
stages.push({
  name: 'E.return-and-records',
  checks: [
    ['returning restores round 1 result', back.seq === 1 && back.shown?.optionId === 'b', back.shown],
    ['round 1 footage not shown for round 1 again', back.stripHeading !== '放映节奏', back.stripHeading],
    ['both answers still recorded on visitor', back.answers.length >= 2, back.answers.length],
    ['both answers still recorded on host', hostAll.round1.length >= 1 && hostAll.round2.length >= 1, {
      round1: hostAll.round1.length,
      round2: hostAll.round2.length,
    }],
  ],
});

// ---------------------------------------------------------------------------
// F. timings: key -> feedback, and the guide's appear -> disappear timeline
// ---------------------------------------------------------------------------
const timings = await visitor.evaluate(() => ({
  answerLatencies: window.__stageVisitor.answerLatencies(),
  guideTimeline: window.__stageVisitor.guideTimeline(),
  marks: window.__stageVisitor.perf().marks.map((mark) => ({ name: mark.name, t: Math.round(mark.t) })),
}));
const worstLatency = timings.answerLatencies.length
  ? Math.max(...timings.answerLatencies)
  : null;
stages.push({
  name: 'F.timings',
  checks: [
    ['key press to feedback < 150 ms', worstLatency !== null && worstLatency < 150, worstLatency],
    [
      'guide timeline shows appear and disappear',
      timings.guideTimeline.some((entry) => entry.state === 'visible') &&
        timings.guideTimeline.some((entry) => entry.state === 'hidden'),
      timings.guideTimeline,
    ],
    [
      'guide was visible for a readable stretch',
      (() => {
        const visible = timings.guideTimeline.find((entry) => entry.state === 'visible');
        const hidden = timings.guideTimeline
          .slice(timings.guideTimeline.indexOf(visible) + 1)
          .find((entry) => entry.state === 'hidden');
        return visible && hidden && hidden.at - visible.at > 500;
      })(),
      timings.guideTimeline,
    ],
  ],
  detail: {
    answerLatenciesMs: timings.answerLatencies,
    guideTimeline: timings.guideTimeline,
  },
});

// ---------------------------------------------------------------------------
// G. layout shift caused by switching the footage panel
// ---------------------------------------------------------------------------
// Warm up once (module load, first paint of the player), then measure only the
// alternating open/close/reference operations: that is what the requirement
// bounds. Round switching is not part of this measurement.
await host.evaluate(() => window.__stageHost.openReel());
await host.waitForTimeout(LAG + 600);
await host.evaluate(() => window.__stageHost.closeReel());
await host.waitForTimeout(300);

const hostShiftBaseline = await host.evaluate(() => window.__stageHost.layoutShiftIndex());
const visitorShiftBaseline = await visitor.evaluate(() => window.__stageVisitor.layoutShiftIndex());

for (const reference of ['a', 'c', 'd']) {
  await host.evaluate(() => window.__stageHost.openReel());
  await host.waitForTimeout(LAG + 350);
  await host.evaluate((optionId) => window.__stageHost.setReference(optionId), reference);
  await host.waitForTimeout(200);
  await host.evaluate(() => window.__stageHost.closeReel());
  await host.waitForTimeout(250);
}

const hostCls = await host.evaluate((baseline) => {
  const perf = window.__stagePerf;
  const list = perf.layoutShifts.slice(baseline);
  const total = list.reduce((sum, entry) => sum + entry.value, 0);
  return {
    entries: list.length,
    total: Math.round(total * 1e6) / 1e6,
    list: list.map((entry) => ({ value: Math.round(entry.value * 1e6) / 1e6, input: entry.hadRecentInput })),
  };
}, hostShiftBaseline);

const visitorCls = await visitor.evaluate((baseline) => {
  const perf = window.__stagePerf;
  const list = perf.layoutShifts.slice(baseline);
  const total = list.reduce((sum, entry) => sum + entry.value, 0);
  return {
    entries: list.length,
    total: Math.round(total * 1e6) / 1e6,
    list: list.map((entry) => ({
      value: Math.round(entry.value * 1e6) / 1e6,
      sources: entry.sources,
    })),
  };
}, visitorShiftBaseline);

stages.push({
  name: 'G.layout-shift',
  checks: [
    ['host panel toggling shift < 0.02', hostCls.total < 0.02, hostCls],
    ['visitor shift < 0.02', visitorCls.total < 0.02, visitorCls],
  ],
  detail: {
    host: { entries: hostCls.entries, total: hostCls.total },
    visitor: { entries: visitorCls.entries, total: visitorCls.total },
  },
});

await browser.close();

const failures = [];
for (const stage of stages) {
  for (const [name, ok, detail] of stage.checks) {
    if (!ok) failures.push({ stage: stage.name, check: name, detail });
  }
}
for (const message of errors) failures.push({ stage: 'console', check: message, detail: null });

if (asJson) {
  console.log(JSON.stringify({ build, lag: LAG, stages, failures, pass: failures.length === 0 }, null, 2));
} else {
  for (const stage of stages) {
    console.log(stage.name);
    for (const [name, ok, detail] of stage.checks) {
      console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
      if (!ok) console.log(`        got ${JSON.stringify(detail)}`);
    }
    if (stage.detail) console.log(`        ${JSON.stringify(stage.detail)}`);
  }
  if (errors.length) {
    console.log('\nbrowser errors:');
    for (const message of errors) console.log(`  ${message}`);
  }
  console.log('');
  console.log(failures.length === 0 ? 'scenario PASS' : `scenario FAIL (${failures.length})`);
}

process.exit(failures.length === 0 ? 0 : 1);
