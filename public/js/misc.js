// Pure helpers shared by the page and the headless flow script. Imported by
// main.js at boot (a tiny file, not a media or subtitle asset) and unit-tested
// directly with node:test.
//
// A cue is visible when start <= t < end. Where cues overlap, both are shown;
// the "primary" one is the most recently started, which is the line a proofreader
// is currently judging.

export function activeCuesAt(cues, t) {
  if (!Array.isArray(cues) || !cues.length || !Number.isFinite(t)) return [];
  return cues.filter((cue) => cue.start <= t && t < cue.end);
}

export function primaryCueAt(cues, t) {
  let best = null;
  if (!Array.isArray(cues) || !cues.length || !Number.isFinite(t)) return null;
  for (const cue of cues) {
    if (cue.start <= t && t < cue.end) {
      if (!best || cue.start > best.start || (cue.start === best.start && cue.end > best.end)) best = cue;
    }
  }
  return best;
}

// Which cue should be highlighted for a given playhead, and whether the
// install state is correct for it: used to report the "first correct display".
export function captionCheck({ cues, t, activeLang, desiredLang }) {
  const active = activeCuesAt(cues, t);
  const primary = primaryCueAt(cues, t);
  const langCorrect = activeLang != null && activeLang === desiredLang;
  return { active, primary, langCorrect, shouldBeVisible: langCorrect && active.length > 0 };
}

export function findCue(cues, id) {
  if (!Array.isArray(cues)) return null;
  return cues.find((cue) => cue.id === id) ?? null;
}

export function overlaps(a, b) {
  if (!a || !b) return false;
  return a.start < b.end && b.start < a.end;
}
