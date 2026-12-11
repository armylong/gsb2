// Pure index math shared by parsing and the map. Kept apart from seatcode.js
// so the map chunk can import it without pulling in parser strings it does not
// need (and vice versa).
export function tierStarts(venue) {
  const starts = [];
  let total = 0;
  for (const tier of venue.tiers) {
    starts.push(total);
    total += tier.sections * tier.rows * tier.seatsPerRow;
  }
  return { starts, total };
}
