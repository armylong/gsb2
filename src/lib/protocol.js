// Protocol and state model shared by the host console and the visitor page.
//
// The host owns the session and publishes versioned snapshots. Every guide,
// reference change and answer is tagged with the round sequence it belongs to.
//
// Visitor rule: every answer that reaches the page is kept as a record under
// the round it belongs to. What is *displayed* is always derived from the
// active round only, so a late snapshot, a late footage card or an old-round
// answer can never replace the result the visitor is looking at right now.

export const EVENT = {
  ROUND_START: 'round-start',
  ROUND_GOTO: 'round-goto',
  GUIDE_OPEN: 'guide-open',
  GUIDE_CLOSE: 'guide-close',
  GUIDE_REFERENCE: 'guide-reference',
  ANSWER: 'answer',
  SNAPSHOT: 'snapshot',
};

export const CHANNEL_NAME = 'gallery-answer-stage:bus:v1';
export const STORAGE_KEY = 'gallery-answer-stage:snapshot:v1';
export const LOCAL_SESSION = 'local-session';

let counter = 0;

export function newId(prefix) {
  counter += 1;
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${counter}-${rand}`;
}

export function createHostState(sessionId = newId('session')) {
  return {
    sessionId,
    rev: 0,
    rounds: [],
    activeSeq: 0,
    guide: null,
    answersBySeq: {},
  };
}

export function snapshotOf(state, ts = Date.now()) {
  if (!state.activeSeq) return null;
  state.rev += 1;
  return {
    type: EVENT.SNAPSHOT,
    id: `${state.sessionId}:snap-${state.rev}`,
    sessionId: state.sessionId,
    rev: state.rev,
    ts,
    rounds: state.rounds.map((round) => ({ ...round })),
    activeSeq: state.activeSeq,
    guide: state.guide ? guestGuide(state.guide) : null,
    answers: Object.values(state.answersBySeq).flatMap((list) =>
      list.map((answer) => ({ ...answer })),
    ),
  };
}

// Only the pointer to a guide travels to the visitor. The explanatory copy and
// the footage itself stay in the lazy guide chunk, so the first screen never
// downloads them.
function guestGuide(guide) {
  return {
    openId: guide.openId,
    seq: guide.seq,
    questionId: guide.questionId,
    guideId: guide.guideId,
    referenceOptionId: guide.referenceOptionId ?? null,
    openedAt: guide.openedAt,
  };
}

// Applies one host action to the authoritative host state.
// Returns true when the host should publish a fresh snapshot.
export function reduceHost(state, action) {
  switch (action.type) {
    case EVENT.ROUND_START: {
      const last = state.rounds[state.rounds.length - 1];
      const seq = last ? last.seq + 1 : 1;
      state.rounds.push({
        seq,
        questionId: action.questionId,
        startedAt: action.ts ?? Date.now(),
        roundMs: action.roundMs ?? 45000,
      });
      state.activeSeq = seq;
      state.guide = null;
      if (!state.answersBySeq[seq]) state.answersBySeq[seq] = [];
      return true;
    }
    case EVENT.ROUND_GOTO: {
      const round = state.rounds.find((entry) => entry.seq === action.seq);
      if (!round) return false;
      state.activeSeq = action.seq;
      state.guide = null;
      if (!state.answersBySeq[action.seq]) state.answersBySeq[action.seq] = [];
      return true;
    }
    case EVENT.GUIDE_OPEN: {
      // Footage can only be opened on the round that is active right now.
      // If the host moved on while the player code was still loading, the
      // open request is dropped here instead of surfacing late.
      if (!state.activeSeq || action.seq !== state.activeSeq) return false;
      const round = state.rounds.find((entry) => entry.seq === state.activeSeq);
      if (!round || round.questionId !== action.questionId) return false;
      if (!action.guideId || !action.heading) return false;
      state.guide = {
        openId: newId('guide'),
        seq: state.activeSeq,
        questionId: action.questionId,
        guideId: action.guideId,
        reelId: action.reelId,
        src: action.src,
        mediaAt: action.mediaAt ?? 0,
        heading: action.heading,
        note: action.note || '',
        referenceOptionId: action.referenceOptionId ?? null,
        openedAt: action.ts ?? Date.now(),
      };
      return true;
    }
    case EVENT.GUIDE_CLOSE: {
      if (!state.guide) return false;
      state.guide = null;
      return true;
    }
    case EVENT.GUIDE_REFERENCE: {
      // A reference change for a round that is no longer active is ignored.
      if (!state.guide || state.guide.seq !== action.seq) return false;
      if (typeof action.referenceOptionId !== 'string') return false;
      if (state.guide.referenceOptionId === action.referenceOptionId) return false;
      state.guide.referenceOptionId = action.referenceOptionId;
      return true;
    }
    case EVENT.ANSWER: {
      const round = state.rounds.find((entry) => entry.seq === action.seq);
      // An answer for a round that exists is kept under that round, even if
      // the host has already moved on to the next one.
      if (!round) return false;
      const list = state.answersBySeq[action.seq] || (state.answersBySeq[action.seq] = []);
      if (list.some((entry) => entry.id === action.id)) return false;
      list.push({
        id: action.id,
        sessionId: state.sessionId,
        seq: action.seq,
        questionId: round.questionId,
        optionId: action.optionId,
        correct: !!action.correct,
        clientId: action.clientId,
        ts: action.ts ?? Date.now(),
        receivedAt: Date.now(),
      });
      return true;
    }
    default:
      return false;
  }
}

export function createVisitorState(clientId = newId('visitor')) {
  return {
    clientId,
    sessionId: LOCAL_SESSION,
    rev: -1,
    ts: -1,
    mode: 'local',
    rounds: [],
    activeSeq: 0,
    questionId: null,
    guide: null,
    answers: [],
    shown: null,
    late: [],
    seen: new Set(),
  };
}

export function bootLocalRound(view, questionId, { ts = Date.now(), roundMs = 45000 } = {}) {
  if (view.rounds.length) return view;
  view.mode = 'local';
  view.sessionId = LOCAL_SESSION;
  view.rounds = [{ seq: 1, questionId, startedAt: ts, roundMs }];
  view.activeSeq = 1;
  view.questionId = questionId;
  view.guide = null;
  deriveShown(view);
  return view;
}

// Returns true when the snapshot was applied. A stale snapshot is recorded
// in view.late but never mutates what is on screen.
export function applySnapshot(view, snapshot) {
  if (!snapshot || snapshot.type !== EVENT.SNAPSHOT) return false;
  if (view.seen.has(snapshot.id)) return false;

  const reason = rejection(view, snapshot);
  if (reason) {
    markLate(view, snapshot, reason);
    view.seen.add(snapshot.id);
    return false;
  }

  view.seen.add(snapshot.id);
  view.sessionId = snapshot.sessionId;
  view.rev = snapshot.rev;
  view.ts = snapshot.ts;
  view.mode = 'host';
  view.rounds = snapshot.rounds.map((round) => ({ ...round }));

  // Answers are cumulative in every snapshot: merge, never replace.
  for (const answer of snapshot.answers || []) mergeAnswer(view, answer);

  view.activeSeq = snapshot.activeSeq;
  const active = activeRound(view);
  view.questionId = active ? active.questionId : null;
  deriveShown(view);

  const incoming = snapshot.guide;
  if (!incoming) {
    view.guide = null;
  } else if (incoming.seq === view.activeSeq && incoming.questionId === view.questionId) {
    view.guide = { ...incoming };
  } else {
    // Footage opened for another round arrived late; keep it out of view.
    markLate(view, incoming, 'stale-guide-dropped');
    view.guide = null;
  }
  return true;
}

function rejection(view, snapshot) {
  if (!snapshot.activeSeq) return 'no-active-round';
  const sameSession = snapshot.sessionId === view.sessionId;
  if (sameSession && snapshot.rev <= view.rev) return 'older-rev';
  if (!sameSession && snapshot.ts < view.ts) return 'older-session';
  if (!snapshot.rounds.some((round) => round.seq === snapshot.activeSeq)) {
    return 'unknown-round';
  }
  return null;
}

export function mergeAnswer(view, answer) {
  if (!answer || !answer.id) return false;
  if (view.answers.some((entry) => entry.id === answer.id)) return false;
  view.answers.push({
    id: answer.id,
    sessionId: answer.sessionId,
    seq: answer.seq,
    questionId: answer.questionId,
    optionId: answer.optionId,
    correct: !!answer.correct,
    clientId: answer.clientId,
    ts: answer.ts,
    receivedAt: answer.receivedAt ?? Date.now(),
  });
  return true;
}

// Records an answer produced on this page. The answer is always kept; the
// displayed feedback is re-derived for the round that is active right now.
export function recordLocalAnswer(view, record) {
  if (view.answers.some((entry) => entry.id === record.id)) return false;
  mergeAnswer(view, record);
  const active = activeRound(view);
  const isActive =
    !!active &&
    record.seq === view.activeSeq &&
    record.questionId === active.questionId &&
    record.sessionId === view.sessionId;
  if (!isActive) markLate(view, record, 'late-answer-recorded');
  deriveShown(view);
  return true;
}

export function deriveShown(view) {
  const active = activeRound(view);
  view.shown = null;
  if (!active) return null;
  let best = null;
  for (const answer of view.answers) {
    if (
      answer.sessionId === view.sessionId &&
      answer.clientId === view.clientId &&
      answer.seq === view.activeSeq &&
      answer.questionId === active.questionId
    ) {
      if (!best || (answer.ts ?? 0) >= (best.ts ?? 0)) best = answer;
    }
  }
  view.shown = best;
  return best;
}

export function markLate(view, event, reason) {
  view.late.push({
    type: event.type,
    id: event.id,
    openId: event.openId,
    seq: event.seq,
    activeSeq: view.activeSeq,
    reason,
    receivedAt: Date.now(),
  });
  if (view.late.length > 80) view.late.shift();
}

export function activeRound(view) {
  return view.rounds.find((round) => round.seq === view.activeSeq) || null;
}

export function hostAnswers(state, seq) {
  return (state.answersBySeq[seq] || []).slice();
}
