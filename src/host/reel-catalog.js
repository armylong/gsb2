import rawGuides from '../data/guides.json';
import rawCues from '../data/reel-cues.json';
import rawReels from '../data/reels.json';
import { QUESTION_BY_ID } from '../lib/bank.js';

// Reel manifest, cue points and reference explanations, host-only.
//
// This is the only path to footage metadata. It is imported dynamically from
// the host console the first time the operator opens the footage panel, so a
// host who never opens it never downloads this data (nor video.js).
const REELS = rawReels.reels;
const REEL_BY_ID = new Map(REELS.map((reel) => [reel.id, reel]));

// Resolves everything needed to open the footage panel for one question.
export function guideFor(questionId) {
  const question = QUESTION_BY_ID.get(questionId);
  if (!question) return null;
  const guideId = question.guideId;
  const copy = rawGuides.guides[guideId];
  const cue = rawCues.cues[guideId];
  const reel = cue ? REEL_BY_ID.get(cue.reelId) : null;
  if (!copy || !cue || !reel) return null;
  return {
    guideId,
    reelId: reel.id,
    reelSrc: reel.src,
    reelLabel: reel.label,
    mediaAt: cue.at,
    heading: copy.heading,
    note: copy.note,
    referenceOptionId: copy.referenceOptionId,
  };
}
