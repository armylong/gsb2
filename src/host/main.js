// Host console.
//
// Its first paint is also lean: the reel catalog (footage metadata, cue
// points, explanations) and the video.js player are behind dynamic imports
// that run only when the operator actually opens the footage panel. A host
// who never opens it never downloads that code or data either.
//
// The host is the source of truth. Every action reduces host state and
// publishes a versioned snapshot, and each guide/answer carries the round it
// belongs to. Nothing is pushed ad hoc.
//
// Slow link: `?lag=1200` lets the harness reproduce late delivery locally.

import {
  EVENT,
  reduceHost,
  createHostState,
  snapshotOf,
  hostAnswers,
} from '../lib/protocol.js';
import { QUESTIONS, DEFAULT_ROUND_MS, optionLabel } from '../lib/bank.js';
import { createBus } from '../lib/bus.js';
import { initPerf, mark, layoutShiftIndex, snapshot as perfSnapshot } from '../lib/perf.js';
import { BUILD_VARIANT } from '../lib/build.js';

const dom = {
  roundSeq: document.querySelector('[data-bind="round-seq"]'),
  sessionChip: document.querySelector('[data-bind="session-chip"]'),
  questionSelect: document.querySelector('[data-bind="question-select"]'),
  roundSelect: document.querySelector('[data-bind="round-select"]'),
  startRound: document.querySelector('[data-action="start-round"]'),
  gotoRound: document.querySelector('[data-action="goto-round"]'),
  toggleReel: document.querySelector('[data-bind="toggle-reel"]'),
  reelStatus: document.querySelector('[data-bind="reel-status"]'),
  reelSlot: document.querySelector('[data-bind="reel-slot"]'),
  reelPlaceholder: document.querySelector('[data-bind="reel-placeholder"]'),
  guide: document.querySelector('[data-bind="guide"]'),
  guideHeading: document.querySelector('[data-bind="guide-heading"]'),
  guideNote: document.querySelector('[data-bind="guide-note"]'),
  guideRef: document.querySelector('[data-bind="guide-ref"]'),
  guideRefRow: document.querySelector('[data-bind="guide-ref-row"]'),
  referenceSelect: document.querySelector('[data-bind="reference-select"]'),
  answers: document.querySelector('[data-bind="answers"]'),
  answerCount: document.querySelector('[data-bind="answer-count"]'),
  answersEmpty: document.querySelector('[data-bind="answers-empty"]'),
  rounds: document.querySelector('[data-bind="rounds"]'),
  footerStatus: document.querySelector('[data-bind="footer-status"]'),
};

const host = createHostState();
const query = new URLSearchParams(window.location.search);
const initialLag = Number(query.get('lag')) || 0;

initPerf(`host-${BUILD_VARIANT}`);
mark('host-boot', { variant: BUILD_VARIANT });

const bus = createBus({
  lag: initialLag,
  onSnapshot: () => {},
  onAnswer: (answer) => {
    // Answers are always recorded under the round they were given in.
    const changed = reduceHost(host, {
      type: EVENT.ANSWER,
      id: answer.id,
      seq: answer.seq,
      questionId: answer.questionId,
      optionId: answer.optionId,
      correct: answer.correct,
      clientId: answer.clientId,
      ts: answer.ts,
    });
    if (changed) {
      mark('answer-recorded', { seq: answer.seq, optionId: answer.optionId });
      publish('answer-recorded');
      render();
    }
  },
});

// ---------------------------------------------------------------------------
// footage panel: lazy modules + player lifecycle
// ---------------------------------------------------------------------------

let modulesPromise = null;
let engine = null;
let activeOpenId = null;

function loadReelModules() {
  if (!modulesPromise) {
    mark('reel-module-request');
    modulesPromise = Promise.all([
      import('../host/reel-catalog.js'),
      import('../host/video-engine.js'),
    ]).then(([catalog, engineModule]) => {
      mark('reel-module-loaded');
      return { catalog, engineModule };
    });
  }
  return modulesPromise;
}

function teardownPlayer() {
  if (engine) {
    engine.destroy();
    engine = null;
  }
  activeOpenId = null;
  dom.reelSlot.dataset.open = 'false';
  dom.reelSlot.innerHTML = '';
  dom.reelPlaceholder.hidden = false;
}

async function openReel() {
  const round = host.rounds.find((entry) => entry.seq === host.activeSeq);
  if (!round || host.guide) return;
  const requestedSeq = round.seq;
  const questionId = round.questionId;

  dom.toggleReel.disabled = true;
  dom.reelStatus.textContent = '正在载入录像模块…';
  mark('reel-open-requested', { seq: requestedSeq, questionId });

  let modules;
  try {
    modules = await loadReelModules();
  } catch {
    dom.reelStatus.textContent = '录像模块载入失败。';
    dom.toggleReel.disabled = false;
    return;
  }

  // The round can change while the module loads on a slow link. The request
  // belongs to the round the operator clicked in; it is dropped, not applied
  // to whatever round is live now.
  if (requestedSeq !== host.activeSeq) {
    dom.reelStatus.textContent = '轮次已切换，本次录像未打开。';
    dom.toggleReel.disabled = false;
    mark('reel-open-dropped', { requestedSeq, activeSeq: host.activeSeq });
    return;
  }

  const guide = modules.catalog.guideFor(questionId);
  if (!guide) {
    dom.reelStatus.textContent = '本轮没有对应的录像说明。';
    dom.toggleReel.disabled = false;
    return;
  }

  const opened = reduceHost(host, {
    type: EVENT.GUIDE_OPEN,
    seq: requestedSeq,
    questionId,
    guideId: guide.guideId,
    reelId: guide.reelId,
    mediaAt: guide.mediaAt,
    heading: guide.heading,
    note: guide.note,
    referenceOptionId: guide.referenceOptionId,
  });
  if (!opened) {
    // The guard inside the reducer covers a round that changed during the
    // last tick; report it in the same place the promise boundary does.
    dom.reelStatus.textContent = '录像未打开（轮次已变化）。';
    dom.toggleReel.disabled = false;
    mark('reel-open-dropped', { requestedSeq, activeSeq: host.activeSeq });
    return;
  }

  const openId = host.guide.openId;
  activeOpenId = openId;

  dom.reelSlot.dataset.open = 'true';
  dom.reelPlaceholder.hidden = true;
  dom.reelSlot.innerHTML = '';
  const mount = document.createElement('div');
  mount.className = 'reel';
  dom.reelSlot.appendChild(mount);

  try {
    engine = modules.engineModule.createEngine(mount, { src: guide.reelSrc });
  } catch {
    dom.reelStatus.textContent = '播放器初始化失败。';
    teardownPlayer();
    reduceHost(host, { type: EVENT.GUIDE_CLOSE });
    publish('guide-open-failed');
    render();
    dom.toggleReel.disabled = false;
    return;
  }

  const capturedOpenId = openId;
  engine.onceReady(() => {
    // Late readiness must never affect a newer guide or newer round.
    if (!host.guide || host.guide.openId !== capturedOpenId) {
      mark('reel-ready-dropped', { openId: capturedOpenId });
      return;
    }
    engine.seek(guide.mediaAt);
    mark('reel-ready', { seq: requestedSeq, openId: capturedOpenId, at: guide.mediaAt });
  });
  engine.play();

  dom.reelStatus.textContent = `录像已就位 · 第 ${requestedSeq} 轮`;
  dom.toggleReel.disabled = false;
  publish('guide-open');
  render();
}

function closeReel() {
  const guide = host.guide;
  if (guide) {
    reduceHost(host, { type: EVENT.GUIDE_CLOSE, seq: guide.seq });
    publish('guide-close');
    mark('guide-closed', { seq: guide.seq });
  }
  teardownPlayer();
  dom.reelStatus.textContent = '录像播放器尚未载入。';
  render();
}

// ---------------------------------------------------------------------------
// actions
// ---------------------------------------------------------------------------

function startRound(questionId = dom.questionSelect.value) {
  reduceHost(host, {
    type: EVENT.ROUND_START,
    questionId,
    roundMs: DEFAULT_ROUND_MS,
  });
  // Leaving a round closes its footage; the player is torn down with it.
  teardownPlayer();
  dom.reelStatus.textContent = '录像播放器尚未载入。';
  publish('round-start');
  mark('round-started', { seq: host.activeSeq, questionId });
  render();
}

function gotoRound(seq) {
  if (!host.rounds.some((round) => round.seq === seq)) return;
  if (seq === host.activeSeq) return;
  reduceHost(host, { type: EVENT.ROUND_GOTO, seq });
  teardownPlayer();
  dom.reelStatus.textContent = '录像播放器尚未载入。';
  publish('round-goto');
  mark('round-goto', { seq });
  render();
}

function setReference(optionId) {
  const guide = host.guide;
  if (!guide) return;
  if (!reduceHost(host, {
    type: EVENT.GUIDE_REFERENCE,
    seq: guide.seq,
    referenceOptionId: optionId,
  })) {
    return;
  }
  publish('guide-reference');
  mark('guide-reference-changed', { seq: guide.seq, referenceOptionId: optionId });
  render();
}

function publish(reason) {
  const snapshot = snapshotOf(host);
  if (!snapshot) return;
  bus.publish(snapshot);
  mark('snapshot-published', { rev: snapshot.rev, reason, activeSeq: snapshot.activeSeq });
}

// ---------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------

function populateQuestionSelect() {
  dom.questionSelect.innerHTML = '';
  for (const question of QUESTIONS) {
    const option = document.createElement('option');
    option.value = question.id;
    option.textContent = `${question.code} · ${question.prompt}`;
    dom.questionSelect.appendChild(option);
  }
}

function render() {
  const round = host.rounds.find((entry) => entry.seq === host.activeSeq);
  dom.roundSeq.textContent = round ? String(round.seq) : '—';
  dom.sessionChip.textContent = `会话 ${host.sessionId.slice(-6)}`;

  renderRoundSelect();
  renderGuide(round);
  renderAnswers(round);
  renderRounds();

  dom.toggleReel.textContent = host.guide ? '关闭录像' : '打开录像';
  dom.footerStatus.textContent = round
    ? `第 ${round.seq} 轮 · ${round.questionId} · 已广播 rev ${host.rev}`
    : '尚未开始轮次';
}

function renderRoundSelect() {
  const previous = Number(dom.roundSelect.value) || host.activeSeq;
  dom.roundSelect.innerHTML = '';
  for (const round of host.rounds) {
    const option = document.createElement('option');
    option.value = String(round.seq);
    option.textContent = `第 ${round.seq} 轮 · ${round.questionId}${round.seq === host.activeSeq ? '（当前）' : ''}`;
    dom.roundSelect.appendChild(option);
  }
  dom.roundSelect.value = String(host.activeSeq || previous || '');
}

function renderGuide(round) {
  const guide = host.guide;
  // Both the player slot and the copy block keep their boxes whether or not
  // footage is open, so opening it cannot shift the panels below.
  const active = !!guide && !!round && guide.seq === round.seq;
  dom.guide.dataset.active = active ? 'true' : 'false';
  dom.guideRefRow.dataset.active = active ? 'true' : 'false';
  dom.referenceSelect.disabled = !active;

  if (!active) {
    dom.guideHeading.textContent = '录像说明未开启';
    dom.guideNote.textContent = '打开录像后可查看片段说明，并在此切换参考答案。';
    dom.guideRef.textContent = '—';
    dom.referenceSelect.innerHTML = '';
    return;
  }

  dom.guideHeading.textContent = guide.heading;
  dom.guideNote.textContent = guide.note;
  const question = QUESTIONS.find((entry) => entry.id === guide.questionId);
  dom.guideRef.textContent = guide.referenceOptionId
    ? optionLabel(question, guide.referenceOptionId)
    : '未指定';

  if (dom.referenceSelect.dataset.guideId !== guide.openId) {
    dom.referenceSelect.dataset.guideId = guide.openId;
    dom.referenceSelect.innerHTML = '';
    for (const option of question.options) {
      const node = document.createElement('option');
      node.value = option.id;
      node.textContent = option.label;
      dom.referenceSelect.appendChild(node);
    }
  }
  dom.referenceSelect.value = guide.referenceOptionId || question.answer;
}

function renderAnswers(round) {
  const list = round ? hostAnswers(host, round.seq) : [];
  dom.answerCount.textContent = `${list.length} 条`;
  dom.answers.innerHTML = '';
  dom.answersEmpty.hidden = list.length > 0;
  for (const answer of list) {
    const question = QUESTIONS.find((entry) => entry.id === answer.questionId);
    const row = document.createElement('li');
    row.className = 'answer-row';
    const tag = document.createElement('span');
    tag.className = answer.correct ? 'tag tag--good' : 'tag tag--bad';
    tag.textContent = answer.correct ? '正确' : '有误';
    const label = document.createElement('span');
    label.textContent = optionLabel(question, answer.optionId);
    const seq = document.createElement('span');
    seq.className = 'tag';
    seq.textContent = `第 ${answer.seq} 轮`;
    row.append(tag, label, seq);
    dom.answers.appendChild(row);
  }
}

function renderRounds() {
  dom.rounds.innerHTML = '';
  for (const round of host.rounds) {
    const row = document.createElement('li');
    row.className = 'round-row';
    row.dataset.active = String(round.seq === host.activeSeq);
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = `第 ${round.seq} 轮`;
    const question = document.createElement('span');
    question.textContent = round.questionId;
    const count = document.createElement('span');
    count.className = 'tag';
    count.textContent = `${hostAnswers(host, round.seq).length} 条作答`;
    row.append(tag, question, count);
    dom.rounds.appendChild(row);
  }
}

// ---------------------------------------------------------------------------
// wiring
// ---------------------------------------------------------------------------

dom.startRound.addEventListener('click', () => startRound());
dom.gotoRound.addEventListener('click', () => gotoRound(Number(dom.roundSelect.value)));
dom.toggleReel.addEventListener('click', () => {
  if (host.guide) closeReel();
  else openReel();
});
dom.referenceSelect.addEventListener('change', () => setReference(dom.referenceSelect.value));

populateQuestionSelect();
resumeOrStart();
render();

function resumeOrStart() {
  const latest = bus.readLatest();
  if (latest && latest.rounds?.length) {
    // Continue the previous in-browser session so a reload does not orphan it.
    host.sessionId = latest.sessionId;
    host.rev = latest.rev;
    host.rounds = latest.rounds.map((round) => ({ ...round }));
    host.activeSeq = latest.activeSeq;
    host.guide = null;
    host.answersBySeq = {};
    for (const answer of latest.answers || []) {
      const list = host.answersBySeq[answer.seq] || (host.answersBySeq[answer.seq] = []);
      if (!list.some((entry) => entry.id === answer.id)) list.push({ ...answer });
    }
    if (host.activeSeq) {
      publish('resume');
      mark('session-resumed', { sessionId: host.sessionId, activeSeq: host.activeSeq });
      return;
    }
  }
  startRound();
}

// ---------------------------------------------------------------------------
// test hooks
// ---------------------------------------------------------------------------

window.__stageHost = {
  sessionId: () => host.sessionId,
  revision: () => host.rev,
  state: () => JSON.parse(JSON.stringify(host)),
  activeSeq: () => host.activeSeq,
  guide: () => (host.guide ? { ...host.guide } : null),
  rounds: () => host.rounds.map((round) => ({ ...round })),
  answers: (seq = host.activeSeq) => JSON.parse(JSON.stringify(hostAnswers(host, seq))),
  startRound: (questionId) => startRound(questionId),
  gotoRound: (seq) => gotoRound(seq),
  openReel: () => openReel(),
  closeReel,
  setReference,
  setLag: (next) => bus.setLag(next),
  latestSnapshot: () => bus.readLatest(),
  mark,
  marks: () => window.__stagePerf?.marks.slice() ?? [],
  perf: () => perfSnapshot(),
  layoutShiftIndex,
};
