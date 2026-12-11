import rawGuides from '../data/guides.json';

// Lazy chunk loaded by the visitor page the first time a live guide arrives.
// It carries only explanatory copy keyed by guide id — no reel sources, no
// footage metadata and no player code.
export const GUIDES = rawGuides.guides;

export function copyForGuide(guideId) {
  const guide = GUIDES[guideId];
  if (!guide) return null;
  return { heading: guide.heading, note: guide.note };
}

export function guideIds() {
  return Object.keys(GUIDES);
}
