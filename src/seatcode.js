// Seat-code parsing and canonical indexing.
// Check-in needs only the small venue index, never the map geometry — that is
// why check-in keeps working when the map is absent, empty or failing.
//
// Accepted input: `S12-08-21`, `C5-3-33`, `B23-22-39`, also `12-08-21`
// (no prefix = stalls). Separators may be -, /, ·, —, or spaces.

import { tierStarts } from "./indices.js";

const CODE_RE =
  /^([A-Z])?\s*([0-9]{1,2})\s*[-/·——\s]\s*([0-9]{1,2})\s*[-/·——\s]\s*([0-9]{1,2})$/i;

export function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

export function formatSeatCode(venue, tierIndex, section, row, seat) {
  const tier = venue.tiers[tierIndex];
  if (!tier) return null;
  return `${tier.prefix}${pad2(section)}-${pad2(row)}-${pad2(seat)}`;
}

export function parseSeatCode(raw, venue) {
  const input = String(raw == null ? "" : raw).trim();
  if (!input) return { ok: false, reason: "empty", message: "请输入座位号" };

  const m = input.toUpperCase().match(CODE_RE);
  if (!m) {
    return {
      ok: false,
      reason: "shape",
      message: "座位号格式应为 S12-08-21 或 12-08-21（区-排-座）",
    };
  }

  const prefix = (m[1] || "S").toUpperCase();
  const section = Number(m[2]);
  const row = Number(m[3]);
  const seat = Number(m[4]);

  const tier = venue.tiers.find((t) => t.prefix.toUpperCase() === prefix);
  if (!tier) {
    return {
      ok: false,
      reason: "tier",
      message: `本场地没有 ${prefix} 开头的区域`,
    };
  }
  if (section < 1 || section > tier.sections) {
    return {
      ok: false,
      reason: "section",
      message: `${tier.name}只有 1–${tier.sections} 区`,
    };
  }
  if (row < 1 || row > tier.rows) {
    return {
      ok: false,
      reason: "row",
      message: `${tier.name}只有 1–${tier.rows} 排`,
    };
  }
  if (seat < 1 || seat > tier.seatsPerRow) {
    return {
      ok: false,
      reason: "seat",
      message: `${tier.name}每排只有 1–${tier.seatsPerRow} 座`,
    };
  }

  const code = formatSeatCode(venue, tier.index, section, row, seat);
  return {
    ok: true,
    code,
    tierIndex: tier.index,
    tierKey: tier.key,
    tierName: tier.name,
    section,
    row,
    seat,
    index: seatIndex(venue, tier.index, section, row, seat),
    description: `${tier.name} ${section} 区 ${row} 排 ${seat} 座`,
  };
}

// Canonical index = tier start + ((section-1)*rows + (row-1))*seatsPerRow + seat-1.
// The fixture generator writes seats in exactly this order; if a future fixture
// reorders them, this must be rejected rather than silently mis-painted.
export function seatIndex(venue, tierIndex, section, row, seat) {
  const { starts } = tierStarts(venue);
  const tier = venue.tiers[tierIndex];
  if (!tier) return -1;
  return (
    starts[tierIndex] +
    ((section - 1) * tier.rows + (row - 1)) * tier.seatsPerRow +
    (seat - 1)
  );
}

export function codeFromIndices(venue, tierIndex, sectionIndex0, rowIndex0, seatIndex0) {
  return formatSeatCode(venue, tierIndex, sectionIndex0 + 1, rowIndex0 + 1, seatIndex0 + 1);
}
