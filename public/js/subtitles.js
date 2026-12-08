// Subtitle loading, validation, caching and language election.
// Only the language the visitor picks is fetched; every other language waits
// for its own click. A late response for a language that is no longer selected
// is cached but never installed, so the picture is never captioned with the
// wrong language.

export class SubtitleError extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = 'SubtitleError';
    this.detail = detail;
  }
}

export function parseSubtitleDocument(data, { courseId, lang }) {
  if (!data || typeof data !== 'object') throw new SubtitleError('subtitle document is not an object');
  if (typeof data.lang === 'string' && data.lang !== lang) {
    throw new SubtitleError(`subtitle file is for "${data.lang}", not "${lang}"`);
  }
  if (typeof data.course === 'string' && data.course !== courseId) {
    throw new SubtitleError(`subtitle file is for course "${data.course}", not "${courseId}"`);
  }
  if (!Array.isArray(data.cues)) throw new SubtitleError('subtitle document has no cues array');

  const cues = [];
  let dropped = 0;
  let sequence = 0;
  for (const raw of data.cues) {
    if (!raw || typeof raw !== 'object') {
      dropped += 1;
      continue;
    }
    const start = Number(raw.start);
    const end = Number(raw.end);
    const text = typeof raw.text === 'string' ? raw.text.trim() : '';
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || !text) {
      dropped += 1;
      continue;
    }
    sequence += 1;
    cues.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : `${lang}-${sequence}`,
      start,
      end,
      text,
      overlapsPrev: false,
    });
  }
  if (!cues.length) throw new SubtitleError('subtitle document contains no usable cues');
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < cues.length; i += 1) {
    cues[i].overlapsPrev = cues[i].start < cues[i - 1].end;
  }
  return { lang, label: typeof data.label === 'string' ? data.label : lang, cues, dropped };
}

function round(n) {
  return Math.round(n * 1000) / 1000;
}

function describeError(err, status) {
  if (status && status >= 400) return `HTTP ${status}`;
  if (err && err.message) return err.message;
  return 'unknown error';
}

export function createSubtitleController({
  courseId,
  languages,
  initialLang,
  probe,
  baseUrl = '/data/subtitles',
  fetchImpl = (...args) => fetch(...args),
  now = () => performance.now(),
  getVideoTime = () => 0,
}) {
  const labels = new Map(languages.map((l) => [l.code, l.label]));
  const entries = new Map();
  for (const l of languages) {
    entries.set(l.code, { status: 'idle', cues: null, error: null, attempts: 0, promise: null, loadedAt: null });
  }
  const listeners = new Set();
  let desired = labels.has(initialLang) ? initialLang : languages[0].code;
  let activeLang = null;
  let generation = 0;
  let disposed = false;

  const entryOf = (lang) => {
    if (!entries.has(lang)) entries.set(lang, { status: 'idle', cues: null, error: null, attempts: 0, promise: null, loadedAt: null });
    return entries.get(lang);
  };

  function emit(type, extra = {}) {
    if (disposed) return;
    const state = getState();
    for (const fn of listeners) {
      try {
        fn(state, { type, ...extra });
      } catch (err) {
        console.error('[subtitles] listener failed', err);
      }
    }
  }

  function ensure(lang, reason) {
    if (disposed) return Promise.resolve();
    const entry = entryOf(lang);
    if (entry.status === 'ready') return Promise.resolve();
    if (entry.status === 'loading') return entry.promise ?? Promise.resolve();

    entry.status = 'loading';
    entry.error = null;
    entry.attempts += 1;
    const attempt = entry.attempts;
    const startedAt = now();
    const url = `${baseUrl}/${courseId}/${lang}.json?attempt=${attempt}`;
    probe.push('subtitle.request', {
      lang,
      courseId,
      attempt,
      reason,
      url,
      videoTime: round(getVideoTime()),
    });

    const promise = (async () => {
      try {
        const res = fetchImpl(url, { cache: 'no-store' });
        const response = await res;
        const text = await response.text();
        if (!response.ok) {
          throw new SubtitleError(`subtitle request failed with HTTP ${response.status}`, {
            status: response.status,
            body: text.slice(0, 160),
          });
        }
        let data;
        try {
          data = JSON.parse(text);
        } catch (err) {
          throw new SubtitleError('subtitle file is not valid JSON');
        }
        const parsed = parseSubtitleDocument(data, { courseId, lang });
        if (disposed) return;
        entry.status = 'ready';
        entry.cues = parsed.cues;
        entry.error = null;
        entry.dropped = parsed.dropped;
        entry.loadedAt = now();
        probe.push('subtitle.loaded', {
          lang,
          attempt,
          status: response.status,
          cues: parsed.cues.length,
          dropped: parsed.dropped,
          ms: round(entry.loadedAt - startedAt),
          videoTime: round(getVideoTime()),
        });
        if (desired === lang) {
          activeLang = lang;
          probe.push('subtitle.install', {
            lang,
            cues: parsed.cues.length,
            videoTime: round(getVideoTime()),
            reason,
            selectionGeneration: generation,
          });
        }
        emit('loaded', { lang, cached: desired !== lang });
      } catch (err) {
        if (disposed) return;
        entry.status = 'error';
        entry.error = describeError(err, err.detail?.status);
        entry.cues = null;
        entry.failedAt = now();
        if (desired === lang) activeLang = null;
        probe.push('subtitle.failed', {
          lang,
          attempt,
          error: entry.error,
          httpStatus: err.detail?.status ?? 0,
          ms: round(entry.failedAt - startedAt),
          videoTime: round(getVideoTime()),
        });
        emit('error', { lang });
      } finally {
        entry.promise = null;
      }
    })();

    entry.promise = promise;
    emit('loading', { lang, reason });
    return promise;
  }

  // Rapid clicks are allowed: this only records the newest selection. If the
  // visitor picks a language whose file is already cached, the switch is
  // immediate. Otherwise the old text is cleared this same frame, and the
  // pending request for that language is either joined (already in flight) or
  // started. A response for an older selection lands in the cache only.
  function select(lang) {
    if (disposed || !labels.has(lang)) return;
    const previous = desired;
    const entry = entryOf(lang);
    if (lang === desired && entry.status === 'ready') return;
    if (lang === desired && entry.status === 'loading') return;
    desired = lang;
    generation += 1;
    probe.push('language.select', {
      from: previous,
      to: lang,
      fromLabel: labels.get(previous) ?? previous,
      toLabel: labels.get(lang),
      videoTime: round(getVideoTime()),
      status: entry.status,
    });

    if (entry.status === 'ready') {
      activeLang = lang;
      probe.push('subtitle.install', {
        lang,
        cues: entry.cues.length,
        videoTime: round(getVideoTime()),
        reason: 'select-cached',
      });
      emit('installed', { lang, cached: true });
      return;
    }

    // Clear immediately rather than leave the previous language's text on
    // screen: the picture must never be paired with the wrong language.
    if (activeLang !== null && activeLang !== lang) {
      activeLang = null;
      emit('cleared', { lang, from: previous });
    }
    ensure(lang, 'select');
    emit('pending', { lang });
  }

  function retry() {
    if (disposed) return Promise.resolve();
    const lang = desired;
    const entry = entryOf(lang);
    if (entry.status === 'loading') return entry.promise ?? Promise.resolve();
    if (entry.status === 'ready') return Promise.resolve();
    probe.push('subtitle.retry', { lang, attempt: entry.attempts + 1, videoTime: round(getVideoTime()) });
    entry.status = 'idle';
    return ensure(lang, 'retry');
  }

  function getState() {
    const desiredEntry = entryOf(desired);
    const activeEntry = activeLang ? entryOf(activeLang) : null;
    return {
      courseId,
      desiredLang: desired,
      desiredLabel: labels.get(desired) ?? desired,
      activeLang,
      activeLabel: activeLang ? labels.get(activeLang) ?? activeLang : null,
      status: desiredEntry.status,
      error: desiredEntry.error,
      attempts: desiredEntry.attempts,
      dropped: desiredEntry.dropped ?? 0,
      cues: activeEntry?.cues ?? [],
      langStatus: Object.fromEntries(languages.map((l) => [l.code, entryOf(l.code).status])),
      labels: Object.fromEntries(labels),
    };
  }

  function dispose() {
    disposed = true;
    listeners.clear();
  }

  // Kick off the selected language as soon as the short is opened.
  ensure(desired, 'initial');

  return {
    select,
    retry,
    getState,
    dispose,
    onState(fn) {
      listeners.add(fn);
      fn(getState(), { type: 'init' });
      return () => listeners.delete(fn);
    },
  };
}
