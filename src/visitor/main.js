// Visitor page implementation.
//
// `start(env)` is called by one of the two entry points:
//   entry-lean.js    — no env; guide copy / reel data / player arrive via
//                      dynamic import only when a guide actually shows up.
//   entry-control.js — env carries the same modules already statically
//                      imported, i.e. the earlier behaviour where the first
//                      screen co-loads the footage bundle. Used as the byte
//                      baseline for the "≥50% smaller first-screen script"
//                      requirement.
//
// Slow-link replay: `?lag=1200` delays every message this page receives, in
// order, so a late guide/reference can be reproduced locally.

import {
  applySnapshot,
  bootLocalRound,
  createVisitorState,
  recordLocalAnswer,
  activeRound,
  newId,
  EVENT,
} from '../lib/protocol.js';
import {
  QUESTIONS,
  QUESTION_BY_ID,
  DEFAULT_ROUND_MS,
  feedbackText,
  optionLabel,
} from '../lib/bank.js';
import { createBus } from '../lib/bus.js';
import {
  initPerf,
  mark,
  recordAnswer,
  snapshot as perfSnapshot,
  layoutShiftIndex,
} from '../lib/perf.js';
import { BUILD_VARIANT } from '../lib/build.js';

const BUILD_LABEL = `${BUILD_VARIANT} build`;

export function start(env = {}) {
  const staticGuide = env.guide || null;

  const dom = {
    root: document.querySelector('.stage'),
    roundSeq: document.querySelector('[data-bind="round-seq"]'),
    modePill: document.querySelector('[data-bind="mode-pill"]'),
    timer: document.querySelector('[data-bind="timer"]'),
    timerBar: document.querySelector('[data-bind="timer-bar"]'),
    timerFill: document.querySelector('[data-bind="timer-fill"]'),
    timerState: document.querySelector('[data-bind="timer-state"]'),
    questionCode: document.querySelector('[data-bind="question-code"]'),
    questionState: document.querySelector('[data-bind="question-state"]'),
    questionPrompt: document.querySelector('[data-bind="question-prompt"]'),
    options: document.querySelector('[data-bind="options"]'),
    feedbackVerdict: document.querySelector('[data-bind="feedback-verdict"]'),
    feedbackMeta: document.querySelector('[data-bind="feedback-meta"]'),
    feedbackText: document.querySelector('[data-bind="feedback-text"]'),
    guideStrip: document.querySelector('[data-bind="guide-strip"]'),
    guideRef: document.querySelector('[data-bind="guide-ref"]'),
    guideHeading: document.querySelector('[data-bind="guide-heading"]'),
    guideNote: document.querySelector('[data-bind="guide-note"]'),
    status: document.querySelector('[data-bind="status"]'),
    buildLine: document.querySelector('[data-bind="build-line"]'),
  };

  const view = createVisitorState();
  const copyCache = new Map();
  let paintedGuide = null; // guide currently on screen (openId + reference)
  let tickHandle = null;
  let renderedQuestionId = null;
  let lastRenderedAnswerId = null;
  let guideModulePromise = null;

  initPerf(`visitor-${BUILD_VARIANT}`);
  mark('visitor-boot', { variant: BUILD_VARIANT, staticGuide: !!staticGuide });

  if (staticGuide) {
    // Control build: the guide copy is part of the first-screen bundle.
    for (const guideId of staticGuide.guideIds()) {
      copyCache.set(guideId, staticGuide.copyForGuide(guideId));
    }
    mark('guide-copy-preloaded', { guides: copyCache.size });
  }

  const initialLag = Number(new URLSearchParams(window.location.search).get('lag')) || 0;

  const bus = createBus({
    lag: initialLag,
    onSnapshot: (snapshot) => {
      const applied = applySnapshot(view, snapshot);
      mark('snapshot-received', { applied, rev: snapshot.rev, session: snapshot.sessionId });
      if (!applied) return;
      render();
      if (view.guide) ensureGuideModule();
    },
    onAnswer: (answer) => {
      if (answer.clientId !== view.clientId) return;
      recordLocalAnswer(view, answer);
      render();
    },
  });

  const latest = bus.readLatest();
  if (latest) applySnapshot(view, latest);
  if (!view.rounds.length) bootLocalRound(view, QUESTIONS[0].id);

  render();
  mark('first-render');
  if (view.guide) ensureGuideModule();

  // -------------------------------------------------------------------------
  // rendering
  // -------------------------------------------------------------------------

  function render() {
    const question = QUESTION_BY_ID.get(view.questionId) || QUESTIONS[0];
    const round = activeRound(view);
    const seq = view.activeSeq || 1;

    dom.roundSeq.textContent = String(seq);
    dom.modePill.textContent = view.mode === 'host' ? '与主持人同步' : '本机答题';
    dom.modePill.classList.toggle('pill--live', view.mode === 'host');
    dom.buildLine.textContent = BUILD_LABEL;
    dom.root.dataset.variant = view.mode;

    dom.questionCode.textContent = question.code;
    if (renderedQuestionId !== question.id) {
      dom.questionPrompt.textContent = question.prompt;
      buildOptionButtons(question);
      renderedQuestionId = question.id;
      mark('question-rendered', { questionId: question.id, seq });
    }
    paintOptions(question);
    paintFeedback(question, round);
    paintTimer(round);
    paintGuide(question);

    dom.questionState.textContent = view.shown ? '已作答' : round ? '请作答' : '本轮结束';
    const lateCount = view.late.length;
    dom.status.textContent =
      view.mode === 'host'
        ? `已与主持人同步 · 第 ${seq} 轮${lateCount ? ` · ${lateCount} 条晚到消息已记录，未覆盖当前结果` : ''}`
        : '本机模式：无需主持人，直接作答。';
  }

  function buildOptionButtons(question) {
    dom.options.innerHTML = '';
    const fragment = document.createDocumentFragment();
    question.options.forEach((option, index) => {
      const key = String(index + 1);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'option';
      button.dataset.optionId = option.id;
      button.dataset.key = key;
      const keyEl = document.createElement('span');
      keyEl.className = 'option__key';
      keyEl.textContent = key;
      const labelEl = document.createElement('span');
      labelEl.className = 'option__label';
      labelEl.textContent = option.label;
      button.append(keyEl, labelEl);
      button.addEventListener('click', () => answerWith(option.id));
      fragment.appendChild(button);
    });
    dom.options.appendChild(fragment);
  }

  function paintOptions(question) {
    const guide = view.guide;
    const referenceId =
      guide && guide.seq === view.activeSeq ? guide.referenceOptionId : null;
    const chosen = view.shown ? view.shown.optionId : null;
    const locked = !!view.shown || !activeRound(view);
    for (const button of dom.options.querySelectorAll('.option')) {
      const id = button.dataset.optionId;
      button.disabled = locked;
      delete button.dataset.state;
      if (chosen) {
        button.dataset.state =
          id === chosen ? (id === question.answer ? 'correct' : 'wrong') : 'dimmed';
      } else if (referenceId && id === referenceId) {
        button.dataset.state = 'reference';
      }
    }
  }

  function paintFeedback(question, round) {
    const shown = view.shown;
    if (!shown) {
      lastRenderedAnswerId = null;
      dom.feedbackVerdict.textContent = round ? '等待作答' : '本轮已结束';
      delete dom.feedbackVerdict.dataset.tone;
      dom.feedbackMeta.textContent = '';
      dom.feedbackText.textContent = round
        ? '按数字键 1–4 或点击选项即可作答，结果会立即出现在这里。'
        : '等待主持人开启下一轮。';
      return;
    }
    if (lastRenderedAnswerId === shown.id) return;
    lastRenderedAnswerId = shown.id;
    dom.feedbackVerdict.textContent = shown.correct ? '回答正确' : '回答有误';
    dom.feedbackVerdict.dataset.tone = shown.correct ? 'correct' : 'wrong';
    dom.feedbackMeta.textContent = `第 ${shown.seq} 轮 · 已记录`;
    dom.feedbackText.textContent = feedbackText(question, shown.correct);
    mark('feedback-painted', { answerId: shown.id, seq: shown.seq });
  }

  function paintTimer(round) {
    if (!round) {
      dom.timer.textContent = '—';
      dom.timerFill.style.width = '0%';
      dom.timerBar.setAttribute('aria-valuenow', '0');
      dom.timerState.textContent = '本轮已结束';
      stopTicker();
      return;
    }
    const total = round.roundMs || DEFAULT_ROUND_MS;
    const remaining = Math.max(0, total - (Date.now() - round.startedAt));
    const pct = Math.max(0, Math.min(100, (remaining / total) * 100));
    dom.timer.textContent = String(Math.ceil(remaining / 1000));
    dom.timerFill.style.width = `${pct}%`;
    dom.timerBar.setAttribute('aria-valuenow', String(Math.round(pct)));
    dom.timerState.textContent = remaining > 0 ? '秒' : '已超时，仍可作答';
    startTicker();
  }

  function startTicker() {
    if (tickHandle) return;
    tickHandle = setInterval(() => {
      if (!activeRound(view)) stopTicker();
    }, 1000);
  }

  function stopTicker() {
    if (tickHandle) clearInterval(tickHandle);
    tickHandle = null;
  }

  function paintGuide(question) {
    const guide = view.guide;
    const active = !!guide && guide.seq === view.activeSeq;
    dom.guideStrip.dataset.active = active ? 'true' : 'false';

    if (!active) {
      if (paintedGuide) {
        mark('guide-cleared', { seq: view.activeSeq, cause: 'state' });
        paintedGuide = null;
      }
      dom.guideRef.textContent = '未开启录像说明';
      dom.guideRef.classList.add('pill--muted');
      dom.guideHeading.textContent = '—';
      dom.guideNote.textContent =
        '主持人尚未打开录像说明；本页不会下载录像相关代码或数据。';
      return;
    }

    if (
      paintedGuide &&
      paintedGuide.openId === guide.openId &&
      paintedGuide.referenceOptionId === guide.referenceOptionId
    ) {
      return; // already on screen
    }

    const firstPaint = !paintedGuide;
    const changedReference =
      !firstPaint && paintedGuide.referenceOptionId !== guide.referenceOptionId;
    const copy = copyCache.get(guide.guideId) || null;

    dom.guideRef.classList.remove('pill--muted');
    dom.guideRef.textContent = guide.referenceOptionId
      ? `参考答案：${optionLabel(question, guide.referenceOptionId)}`
      : '录像讲解';
    dom.guideHeading.textContent = copy ? copy.heading : '录像讲解';
    dom.guideNote.textContent = copy ? copy.note : '主持人正在准备录像说明…';

    paintedGuide = {
      openId: guide.openId,
      seq: guide.seq,
      guideId: guide.guideId,
      referenceOptionId: guide.referenceOptionId,
      hasCopy: !!copy,
    };

    mark(
      changedReference
        ? 'guide-reference-changed'
        : firstPaint
          ? 'guide-painted'
          : 'guide-copy-painted',
      {
        seq: guide.seq,
        guideId: guide.guideId,
        referenceOptionId: guide.referenceOptionId,
      },
    );
  }

  // -------------------------------------------------------------------------
  // lazy guide module
  // -------------------------------------------------------------------------

  function ensureGuideModule() {
    if (staticGuide) return null; // control build already has the copy
    if (guideModulePromise) return guideModulePromise;
    mark('guide-module-request');
    guideModulePromise = import('../guide/guide-copy.js')
      .then((module) => {
        mark('guide-module-loaded');
        for (const guideId of module.guideIds()) {
          copyCache.set(guideId, module.copyForGuide(guideId));
        }
        // Repaint if a guide is on screen and its copy just arrived.
        if (view.guide && paintedGuide && !paintedGuide.hasCopy) {
          paintedGuide = null;
          render();
        }
        return module;
      })
      .catch(() => {
        dom.guideNote.textContent = '讲解文案载入失败，答题仍可继续。';
        return null;
      });
    return guideModulePromise;
  }

  // -------------------------------------------------------------------------
  // answering
  // -------------------------------------------------------------------------

  function answerWith(optionId) {
    const round = activeRound(view);
    if (!round || view.shown) return;
    const question = QUESTION_BY_ID.get(round.questionId);
    if (!question) return;

    const ts = Date.now();
    const keyMark = mark('answer-key', {
      optionId,
      seq: view.activeSeq,
      questionId: round.questionId,
    });

    const record = {
      id: newId('answer'),
      sessionId: view.sessionId,
      clientId: view.clientId,
      seq: view.activeSeq,
      questionId: round.questionId,
      optionId,
      correct: question.answer === optionId,
      ts,
    };
    // Local feedback lands immediately; the record is kept even if the host
    // has already moved on to a newer round.
    recordLocalAnswer(view, record);
    render();

    const paintedAt = performance.now();
    const latencyMs = paintedAt - keyMark.t;
    recordAnswer({ ...record, paintedAt, latencyMs });
    mark('answer-painted', { answerId: record.id, latencyMs });

    if (view.mode === 'host' && bus.supported) {
      bus.publishAnswer({ type: EVENT.ANSWER, ...record });
    }
  }

  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const index = Number(event.key) - 1;
    if (!Number.isInteger(index) || index < 0 || index > 3) return;
    const node = dom.options.querySelector(`.option[data-key="${event.key}"]`);
    if (node && !node.disabled) {
      event.preventDefault();
      answerWith(node.dataset.optionId);
    }
  });

  window.addEventListener('beforeunload', () => stopTicker());

  // -------------------------------------------------------------------------
  // guide timeline: appearance → disappearance, observed on the real DOM
  // -------------------------------------------------------------------------

  const guideTimeline = [];
  const guideObserver = new MutationObserver((records) => {
    const active = dom.guideStrip.dataset.active === 'true';
    const last = guideTimeline[guideTimeline.length - 1];
    const state = active ? 'visible' : 'hidden';
    if (last && last.state === state) {
      last.mutations += records.length;
      return;
    }
    guideTimeline.push({
      state,
      at: Math.round(performance.now()),
      seq: view.activeSeq,
      referenceOptionId: view.guide?.referenceOptionId ?? null,
      mutations: records.filter(
        (record) =>
          record.type === 'attributes' ||
          record.target === dom.guideHeading ||
          record.target === dom.guideNote,
      ).length,
    });
    mark(`guide-${state}`, { seq: view.activeSeq, at: guideTimeline.at(-1).at });
  });
  guideObserver.observe(dom.guideStrip, {
    attributes: true,
    attributeFilter: ['data-active'],
    subtree: true,
    childList: true,
    characterData: true,
  });

  // -------------------------------------------------------------------------
  // test hooks
  // -------------------------------------------------------------------------

  window.__stageVisitor = {
    clientId: view.clientId,
    state: () =>
      JSON.parse(
        JSON.stringify({ ...view, seen: undefined }, (key, value) =>
          key === 'seen' ? undefined : value,
        ),
      ),
    answers: () => JSON.parse(JSON.stringify(view.answers)),
    late: () => JSON.parse(JSON.stringify(view.late)),
    shown: () => (view.shown ? { ...view.shown } : null),
    activeSeq: () => view.activeSeq,
    questionId: () => view.questionId,
    guide: () => (view.guide ? { ...view.guide } : null),
    mode: () => view.mode,
    guideModuleLoaded: () => !!guideModulePromise || !!staticGuide,
    copyLoaded: () => copyCache.size,
    perf: () => perfSnapshot(),
    layoutShiftIndex,
    mark,
    setLag: bus.setLag,
    pending: bus.pending,
    answer: answerWith,
    guideTimeline: () => JSON.parse(JSON.stringify(guideTimeline)),
    answerLatencies: () =>
      perfSnapshot()
        .answers.map((answer) => Math.round(answer.latencyMs * 1000) / 1000),
  };

  return { view, bus, answerWith };
}
