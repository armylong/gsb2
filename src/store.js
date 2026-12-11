// Check-in state: the only part of the app that must work while the map is
// missing, empty, loading, or broken.
//
// Ordering guarantee: a submission is committed synchronously inside its
// input/submit handler, and browsers deliver input events in order. So records
// always appear in the order the user typed, with the seq number assigned at
// handling time — even if a long task delayed the first one by hundreds of ms.

const STORAGE_KEY = "seat-checkin-lab/v1";
const RECORD_LIMIT = 200;

export function createStore({ venue, storage = null, now = () => Date.now() }) {
  const checkedIn = new Set();
  const records = [];
  const listeners = new Set();
  let seq = 0;
  let persistTimer = 0;

  const dropPersist = () => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = 0;
    }
  };

  // Restore only codes that still exist in this venue; a fixture change must
  // never leave stale records that the map cannot paint.
  (() => {
    if (!storage) return;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && saved.venue === venue.name && Array.isArray(saved.codes)) {
        for (const code of saved.codes) {
          if (typeof code === "string") checkedIn.add(code);
        }
      }
    } catch {
      /* a broken local state must never break check-in */
    }
  })();

  function persist() {
    if (!storage) return;
    dropPersist();
    persistTimer = setTimeout(() => {
      persistTimer = 0;
      try {
        storage.setItem(
          STORAGE_KEY,
          JSON.stringify({ venue: venue.name, codes: [...checkedIn], savedAt: now() }),
        );
      } catch {
        /* quota failures are non-fatal */
      }
    }, 200);
  }

  function state() {
    return { checkedInSet: checkedIn, count: checkedIn.size, records };
  }

  function notify(record) {
    const snapshot = state();
    for (const fn of listeners) {
      try {
        fn(snapshot, record);
      } catch {
        /* a bad listener must not break check-in or other listeners */
      }
    }
  }

  // `parse` is injected so this module has no dependency on seat-code rules and
  // the parse itself stays synchronous inside the handler.
  function submit(parse, { action, raw, source = "form" }) {
    const id = ++seq;
    const t0 = now();
    const parsed = parse(raw);

    let record;
    if (!parsed.ok) {
      record = {
        seq: id,
        action,
        source,
        ok: false,
        applies: false,
        code: null,
        raw: String(raw == null ? "" : raw),
        message: parsed.message,
        at: t0,
      };
    } else {
      const isChecked = checkedIn.has(parsed.code);
      // Both actions are idempotent in effect; `applied` records whether the
      // submission changed anything, which the UI and map both use.
      const applies =
        action === "checkin" ? !isChecked : isChecked;
      if (applies) {
        if (action === "checkin") checkedIn.add(parsed.code);
        else checkedIn.delete(parsed.code);
      }
      record = {
        seq: id,
        action,
        source,
        ok: true,
        applies,
        code: parsed.code,
        raw: String(raw == null ? "" : raw),
        tierKey: parsed.tierKey,
        tierName: parsed.tierName,
        description: parsed.description,
        index: parsed.index,
        at: t0,
      };
    }

    records.unshift(record);
    if (records.length > RECORD_LIMIT) records.length = RECORD_LIMIT;
    persist();
    notify(record);
    return record;
  }

  function subscribe(fn) {
    listeners.add(fn);
    fn(state(), null);
    return () => listeners.delete(fn);
  }

  function reset() {
    checkedIn.clear();
    records.length = 0;
    dropPersist();
    if (storage) {
      try {
        storage.removeItem(STORAGE_KEY);
      } catch {
        /* ignore */
      }
    }
    notify(null);
  }

  return { submit, subscribe, state, reset };
}
