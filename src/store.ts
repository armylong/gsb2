import { useEffect, useReducer, useRef } from 'react';
import { api, ApiError } from './api';
import type { DutyNote, Reading, Station } from './api';

// ---------------------------------------------------------------------------
// The whole app is one small reducer. Every async result is keyed by a request
// sequence number *and* the station it belongs to, and reducers refuse to apply
// results that no longer match what the operator is looking at. That single rule
// is what stops "old station overwrites new station" everywhere in the UI.
// ---------------------------------------------------------------------------

export type LoadState = 'loading' | 'ready' | 'error';

export interface ReadingSlot {
  state: LoadState;
  reading: Reading | null;
  error: string | null;
}

export interface NotesSlot {
  state: LoadState;
  notes: DutyNote[];
  error: string | null;
}

export interface HistorySlot {
  state: LoadState | 'idle';
  payload: import('../shared/types').HistoryPayload | null;
  error: string | null;
  /** Monotonic for this slot; late payloads with a different key are discarded. */
  requestKey: number;
  /** True while a retry is in flight but an earlier chart is still shown. */
  retrying: boolean;
  /** Monotonic access stamp; bounds how many payloads are kept in memory. */
  lastUsed: number;
  /** Bumped on dismiss; late results for a closed detail are discarded. */
  epoch: number;
}

export interface NoteDraft {
  text: string;
  author: string;
}

export interface Receipt {
  requestId: string;
  stationId: string;
  stationName: string;
  text: string;
  author: string;
  submittedAt: number;
  status: 'pending' | 'confirmed' | 'failed';
  error?: string;
}

export interface AppState {
  bootstrap: { state: LoadState; stations: Station[]; error: string | null };
  /** Last known reading per station, seeded by bootstrap. Used for an instant
   *  card on switch and kept even if a live refresh fails. */
  readings: Record<string, Reading>;
  currentStationId: string | null;
  /** Incremented whenever the operator switches station; invalidates notes fetches. */
  stationEpoch: number;
  reading: ReadingSlot;
  notes: NotesSlot;
  histories: Record<string, HistorySlot>;
  drafts: Record<string, NoteDraft>;
  receipts: Receipt[];
  notesRequestKey: number;
}

export type Action =
  | { type: 'bootstrap/pending' }
  | {
      type: 'bootstrap/success';
      stations: Station[];
      readings: Reading[];
      requestedStationId: string | null;
    }
  | { type: 'bootstrap/failure'; error: string }
  | { type: 'station/selected'; stationId: string; reading: Reading | null }
  | { type: 'reading/pending'; stationId: string }
  | { type: 'reading/success'; stationId: string; reading: Reading }
  | { type: 'reading/failure'; stationId: string; error: string }
  | { type: 'notes/pending'; stationId: string; requestKey: number }
  | { type: 'notes/success'; stationId: string; requestKey: number; notes: DutyNote[] }
  | { type: 'notes/failure'; stationId: string; requestKey: number; error: string }
  | {
      type: 'history/pending';
      stationId: string;
      requestKey: number;
      retry: boolean;
      lastUsed: number;
      epoch: number;
    }
  | {
      type: 'history/success';
      stationId: string;
      requestKey: number;
      payload: import('../shared/types').HistoryPayload;
      epoch: number;
    }
  | {
      type: 'history/failure';
      stationId: string;
      requestKey: number;
      error: string;
      epoch: number;
    }
  | { type: 'history/dismiss'; stationId: string }
  | { type: 'draft/change'; stationId: string; field: 'text' | 'author'; value: string }
  | { type: 'draft/set'; stationId: string; text: string }
  | { type: 'draft/clear'; stationId: string; text: string }
  | { type: 'receipt/added'; receipt: Receipt }
  | {
      type: 'receipt/confirmed';
      requestId: string;
      note: DutyNote;
      stationId: string;
      text: string;
    }
  | { type: 'receipt/failed'; requestId: string; error: string }
  | { type: 'receipts/remove'; requestId: string };

const MAX_RECEIPTS = 8;
/** Keep at most this many station history payloads in memory. Each payload is
 *  ~40k numbers; retaining one per visited station would grow without bound. */
const MAX_RETAINED_HISTORIES = 3;

function defaultDraft(): NoteDraft {
  return { text: '', author: '本机值班员' };
}

export const initialState: AppState = {
  bootstrap: { state: 'loading', stations: [], error: null },
  readings: {},
  currentStationId: null,
  stationEpoch: 0,
  reading: { state: 'loading', reading: null, error: null },
  notes: { state: 'loading', notes: [], error: null },
  histories: {},
  drafts: {},
  receipts: [],
  notesRequestKey: 0,
};

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return '未知错误';
}

/** Keeps the active station's detail plus the most recently used others. */
function pruneHistories(
  histories: Record<string, HistorySlot>,
  keepStationId: string | null,
): Record<string, HistorySlot> {
  const ids = Object.keys(histories);
  if (ids.length <= MAX_RETAINED_HISTORIES) return histories;
  const removable = ids
    .filter((id) => id !== keepStationId)
    .map((id) => ({ id, lastUsed: histories[id]!.lastUsed }))
    .sort((a, b) => a.lastUsed - b.lastUsed);
  const result = { ...histories };
  let excess = ids.length - MAX_RETAINED_HISTORIES;
  for (const entry of removable) {
    if (excess <= 0) break;
    delete result[entry.id];
    excess -= 1;
  }
  return result;
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'bootstrap/pending':
      return {
        ...state,
        bootstrap: { ...state.bootstrap, state: 'loading', error: null },
      };

    case 'bootstrap/success': {
      const requested =
        action.requestedStationId &&
        action.stations.some((s) => s.id === action.requestedStationId)
          ? action.requestedStationId
          : (action.stations[0]?.id ?? null);
      if (!requested) {
        return {
          ...state,
          bootstrap: { state: 'ready', stations: action.stations, error: null },
        };
      }
      const readings: Record<string, Reading> = {};
      for (const reading of action.readings) readings[reading.stationId] = reading;
      const seedReading = readings[requested] ?? null;
      const previous = state.stationEpoch;
      return {
        ...state,
        bootstrap: { state: 'ready', stations: action.stations, error: null },
        readings,
        currentStationId: requested,
        stationEpoch: previous + 1,
        reading: { state: seedReading ? 'ready' : 'loading', reading: seedReading, error: null },
        notes: { state: 'loading', notes: [], error: null },
      };
    }

    case 'bootstrap/failure':
      return { ...state, bootstrap: { ...state.bootstrap, state: 'error', error: action.error } };

    case 'station/selected': {
      if (action.stationId === state.currentStationId) return state;
      // The switch paints the station's own last known reading instantly. A
      // reading from a *different* station is never carried across, and a
      // history detail is never carried across either.
      const cached = action.reading ?? state.readings[action.stationId] ?? null;
      return {
        ...state,
        currentStationId: action.stationId,
        stationEpoch: state.stationEpoch + 1,
        reading: { state: cached ? 'ready' : 'loading', reading: cached, error: null },
        notes: { state: 'loading', notes: [], error: null },
        histories: pruneHistories(state.histories, action.stationId),
      };
    }

    case 'reading/pending': {
      if (action.stationId !== state.currentStationId) return state;
      return {
        ...state,
        reading: { state: state.reading.reading ? 'ready' : 'loading', reading: state.reading.reading, error: null },
      };
    }

    case 'reading/success': {
      const readings = { ...state.readings, [action.stationId]: action.reading };
      if (action.stationId !== state.currentStationId) return { ...state, readings };
      return {
        ...state,
        readings,
        reading: { state: 'ready', reading: action.reading, error: null },
      };
    }

    case 'reading/failure': {
      if (action.stationId !== state.currentStationId) return state;
      // Data unavailable does not blank the last good number, and never blocks
      // duty-note entry.
      return {
        ...state,
        reading: {
          state: 'error',
          reading: state.reading.reading,
          error: action.error,
        },
      };
    }

    case 'notes/pending': {
      if (action.stationId !== state.currentStationId) return state;
      return {
        ...state,
        notesRequestKey: action.requestKey,
        notes: { state: 'loading', notes: state.notes.notes, error: null },
      };
    }

    case 'notes/success': {
      if (action.stationId !== state.currentStationId) return state;
      if (action.requestKey !== state.notesRequestKey) return state;
      return { ...state, notes: { state: 'ready', notes: action.notes, error: null } };
    }

    case 'notes/failure': {
      if (action.stationId !== state.currentStationId) return state;
      if (action.requestKey !== state.notesRequestKey) return state;
      return {
        ...state,
        notes: { state: 'error', notes: state.notes.notes, error: action.error },
      };
    }

    case 'history/pending': {
      const previous = state.histories[action.stationId];
      const keepPrevious = action.retry && Boolean(previous?.payload);
      const slot: HistorySlot = {
        // A retry holds the previous render instead of flashing a skeleton; a
        // first load has nothing to hold.
        state: keepPrevious ? 'ready' : 'loading',
        payload: keepPrevious ? previous!.payload : null,
        error: null,
        requestKey: action.requestKey,
        retrying: keepPrevious,
        lastUsed: action.lastUsed,
        epoch: action.epoch,
      };
      const histories = { ...state.histories, [action.stationId]: slot };
      return { ...state, histories: pruneHistories(histories, state.currentStationId) };
    }

    case 'history/success': {
      const slot = state.histories[action.stationId];
      if (!slot || slot.requestKey !== action.requestKey) return state;
      if (action.payload.stationId !== action.stationId) return state;
      // The detail was closed (epoch bumped) before the payload arrived: the
      // operator asked to stop looking at it, so it is not silently re-opened.
      if (slot.epoch !== action.epoch) return state;
      // Remember it under its own station key — the operator may come back — and
      // never render it for a different station. If that station is no longer on
      // screen, the slot is invisible anyway.
      return {
        ...state,
        histories: {
          ...state.histories,
          [action.stationId]: {
            state: 'ready',
            payload: action.payload,
            error: null,
            requestKey: action.requestKey,
            retrying: false,
            lastUsed: slot.lastUsed,
            epoch: slot.epoch,
          },
        },
      };
    }

    case 'history/failure': {
      const slot = state.histories[action.stationId];
      if (!slot || slot.requestKey !== action.requestKey) return state;
      if (slot.epoch !== action.epoch) return state;
      // Keep whatever was last rendered so a failed retry never blanks a valid
      // detail; the error banner explains the data is stale.
      return {
        ...state,
        histories: {
          ...state.histories,
          [action.stationId]: {
            state: 'error',
            payload: slot.payload,
            error: action.error,
            requestKey: action.requestKey,
            retrying: false,
            lastUsed: slot.lastUsed,
            epoch: slot.epoch,
          },
        },
      };
    }

    case 'history/dismiss': {
      const slot = state.histories[action.stationId];
      if (!slot) return state;
      // Bump the slot epoch so an in-flight payload cannot re-open a detail the
      // operator just closed; the payload itself is released.
      return {
        ...state,
        histories: {
          ...state.histories,
          [action.stationId]: {
            state: 'idle',
            payload: null,
            error: null,
            requestKey: slot.requestKey + 1,
            retrying: false,
            lastUsed: slot.lastUsed,
            epoch: slot.epoch + 1,
          },
        },
      };
    }

    case 'draft/change': {
      const current = state.drafts[action.stationId] ?? defaultDraft();
      return {
        ...state,
        drafts: {
          ...state.drafts,
          [action.stationId]: { ...current, [action.field]: action.value },
        },
      };
    }

    case 'draft/set': {
      const current = state.drafts[action.stationId] ?? defaultDraft();
      return {
        ...state,
        drafts: {
          ...state.drafts,
          [action.stationId]: { ...current, text: action.text },
        },
      };
    }

    case 'draft/clear':
      // Clear only the exact text that was submitted; later typing is preserved.
      if ((state.drafts[action.stationId]?.text ?? '') !== action.text) return state;
      return {
        ...state,
        drafts: {
          ...state.drafts,
          [action.stationId]: { ...state.drafts[action.stationId]!, text: '' },
        },
      };

    case 'receipt/added':
      return { ...state, receipts: [action.receipt, ...state.receipts].slice(0, MAX_RECEIPTS) };

    case 'receipt/confirmed': {
      const receipts = state.receipts.map((r) =>
        r.requestId === action.requestId ? { ...r, status: 'confirmed' as const } : r,
      );
      const notes =
        state.notes.notes.some((n) => n.id === action.note.id)
          ? state.notes.notes
          : [action.note, ...state.notes.notes];
      return {
        ...state,
        receipts,
        // A confirmed note is appended even when the older list failed to load:
        // the operator must see what they just submitted.
        notes:
          action.stationId === state.currentStationId ? { ...state.notes, notes } : state.notes,
      };
    }

    case 'receipts/remove':
      return {
        ...state,
        receipts: state.receipts.filter((r) => r.requestId !== action.requestId),
      };

    case 'receipt/failed':
      return {
        ...state,
        receipts: state.receipts.map((r) =>
          r.requestId === action.requestId
            ? { ...r, status: 'failed' as const, error: action.error }
            : r,
        ),
      };

    default:
      return state;
  }
}

export function useApp() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;

  // One controller per in-flight request, tagged with what it was fetching, so
  // a station switch can abort the previous station's *opening* requests while
  // leaving its history download running (returning to that station should be
  // instant). Abort on unmount still cancels everything.
  const controllers = useRef(
    new Map<AbortController, { stationId: string; kind: 'reading' | 'notes' | 'history' | 'submit' }>(),
  );
  const notesSeq = useRef(0);
  const historySeq = useRef<Record<string, number>>({});
  const historyAccess = useRef(0);

  useEffect(() => {
    const live = controllers.current;
    return () => {
      for (const c of live.keys()) c.abort();
      live.clear();
    };
  }, []);

  function newController(
    stationId: string,
    kind: 'reading' | 'notes' | 'history' | 'submit',
  ): AbortController {
    const controller = new AbortController();
    controllers.current.set(controller, { stationId, kind });
    controller.signal.addEventListener(
      'abort',
      () => controllers.current.delete(controller),
      { once: true },
    );
    return controller;
  }

  /** Abort reading/notes opens for a station that is no longer on screen.
   *  Submissions always run to completion (the record must not be lost), and
   *  history downloads keep going so returning to that station is instant. */
  function abortOpensFor(stationId: string) {
    for (const [controller, meta] of controllers.current) {
      if (meta.stationId === '*' || meta.stationId === stationId) continue;
      if (meta.kind === 'reading' || meta.kind === 'notes') controller.abort();
    }
  }

  async function loadNotes(stationId: string) {
    const requestKey = ++notesSeq.current;
    dispatch({ type: 'notes/pending', stationId, requestKey });
    const controller = newController(stationId, 'notes');
    try {
      const response = await api.notes(stationId, controller.signal);
      if (controller.signal.aborted) return;
      dispatch({ type: 'notes/success', stationId, requestKey, notes: response.notes });
    } catch (error) {
      if (controller.signal.aborted) return;
      dispatch({ type: 'notes/failure', stationId, requestKey, error: errorMessage(error) });
    }
  }

  async function loadHistory(stationId: string, retry: boolean) {
    const requestKey = (historySeq.current[stationId] ?? 0) + 1;
    historySeq.current[stationId] = requestKey;
    const epoch = stateRef.current.histories[stationId]?.epoch ?? 0;
    dispatch({
      type: 'history/pending',
      stationId,
      requestKey,
      retry,
      lastUsed: ++historyAccess.current,
      epoch,
    });
    const controller = newController(stationId, 'history');
    try {
      const payload = await api.history(stationId, controller.signal);
      if (controller.signal.aborted) return;
      if (payload.stationId !== stationId) return;
      dispatch({ type: 'history/success', stationId, requestKey, payload, epoch });
    } catch (error) {
      if (controller.signal.aborted) return;
      dispatch({
        type: 'history/failure',
        stationId,
        requestKey,
        error: errorMessage(error),
        epoch,
      });
    }
  }

  async function loadReading(stationId: string) {
    dispatch({ type: 'reading/pending', stationId });
    const controller = newController(stationId, 'reading');
    try {
      const reading = await api.reading(stationId, controller.signal);
      if (controller.signal.aborted) return;
      dispatch({ type: 'reading/success', stationId, reading });
    } catch (error) {
      if (controller.signal.aborted) return;
      dispatch({ type: 'reading/failure', stationId, error: errorMessage(error) });
    }
  }

  async function bootstrap() {
    dispatch({ type: 'bootstrap/pending' });
    try {
      const response = await api.bootstrap(newController('*', 'reading').signal);
      const requested = stateRef.current.currentStationId;
      dispatch({
        type: 'bootstrap/success',
        stations: response.stations,
        readings: response.readings,
        requestedStationId: requested,
      });
    } catch (error) {
      dispatch({ type: 'bootstrap/failure', error: errorMessage(error) });
    }
  }

  async function selectStation(stationId: string) {
    const reading = stateRef.current.readings[stationId] ?? null;
    if (stationId === stateRef.current.currentStationId) {
      // Same station tapped again: no state change, but refresh its live data.
      void loadReading(stationId);
      void loadNotes(stationId);
      return;
    }
    // Leaving a station cancels its pending reading/notes opens; the history
    // download keeps going and is stored under its own station key.
    abortOpensFor(stationId);
    dispatch({ type: 'station/selected', stationId, reading });
    void loadReading(stationId);
  }

  function newRequestId(): string {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  async function submitNote(stationId: string, text: string, author: string) {
    return sendNote(stationId, text, author, newRequestId());
  }

  /** Re-sends a failed receipt verbatim, with a fresh idempotency key. The
   *  original draft is only cleared by a confirmation, so a failed submit
   *  leaves the text exactly where the operator left it. */
  async function resubmitNote(receipt: Receipt) {
    if (receipt.status !== 'failed') return;
    dispatch({ type: 'receipts/remove', requestId: receipt.requestId });
    return sendNote(receipt.stationId, receipt.text, receipt.author, newRequestId());
  }

  async function sendNote(stationId: string, text: string, author: string, requestId: string) {
    const station = stateRef.current.bootstrap.stations.find((s) => s.id === stationId);
    const normalizedText = text.trim();
    dispatch({
      type: 'receipt/added',
      receipt: {
        requestId,
        stationId,
        stationName: station?.name ?? stationId,
        text: normalizedText,
        author,
        submittedAt: Date.now(),
        status: 'pending',
      },
    });
    const controller = newController(stationId, 'submit');
    try {
      const response = await api.submitNote(
        stationId,
        { requestId, text: normalizedText, author },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      dispatch({
        type: 'receipt/confirmed',
        requestId,
        note: response.note,
        stationId,
        text: normalizedText,
      });
      dispatch({ type: 'draft/clear', stationId, text: normalizedText });
      // Notes list for the submitted station is now stale; refresh only if it is
      // still on screen.
      if (stateRef.current.currentStationId === stationId) {
        void loadNotes(stationId);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      dispatch({ type: 'receipt/failed', requestId, error: errorMessage(error) });
    }
  }

  return {
    state,
    bootstrap,
    selectStation,
    resubmitNote,
    loadReading,
    loadNotes,
    loadHistory,
    submitNote,
    dispatch,
  };
}
