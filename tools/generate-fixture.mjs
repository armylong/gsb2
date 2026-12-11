// Deterministic fictional venue generator.
// Writes fixtures/venue.json (small structural index used by check-in) and
// fixtures/seat-geometry.json (large per-seat geometry used only by the map).
// Re-running always produces byte-identical files.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "fixtures");

// Horseshoe hall: stage at the top, tiers of concentric arcs opening downward.
// Angles are degrees with 90 pointing down; each section occupies one arc slice.
const CENTER = { x: 0, y: 0 };
const TIERS = [
  {
    key: "stalls",
    name: "正厅",
    prefix: "S",
    sections: 24,
    rows: 32,
    seatsPerRow: 33,
    radius0: 1150,
    rowGap: 20,
    arcStartDeg: 38,
    arcEndDeg: 142,
    color: "#3f6fd8",
    seatColor: "#dfe8fb",
  },
  {
    key: "circle",
    name: "楼座",
    prefix: "C",
    sections: 21,
    rows: 26,
    seatsPerRow: 35,
    radius0: 1900,
    rowGap: 20,
    arcStartDeg: 33,
    arcEndDeg: 147,
    color: "#8a5cd8",
    seatColor: "#eee6fb",
  },
  {
    key: "balcony",
    name: "顶层",
    prefix: "B",
    sections: 23,
    rows: 22,
    seatsPerRow: 39,
    radius0: 2500,
    rowGap: 18,
    arcStartDeg: 28,
    arcEndDeg: 152,
    color: "#c47a2c",
    seatColor: "#fbefdf",
  },
];

const SEAT_W = 2.4;
const SEAT_H = 3.1;
const MARGIN = 40;
const round2 = (n) => Math.round(n * 100) / 100;

const deg2rad = (d) => (d * Math.PI) / 180;

function buildSeats() {
  const seats = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  TIERS.forEach((tier, tierIndex) => {
    const span = (tier.arcEndDeg - tier.arcStartDeg) / tier.sections;
    for (let section = 0; section < tier.sections; section++) {
      const a0 = tier.arcStartDeg + section * span;
      const a1 = a0 + span;
      for (let row = 0; row < tier.rows; row++) {
        const radius = tier.radius0 + row * tier.rowGap;
        // Inset the seat run inside the section's arc slice so neighbours
        // never touch, the way a real section has aisles between it and the next.
        const edge = span * 0.09;
        for (let seat = 0; seat < tier.seatsPerRow; seat++) {
          const t = (seat + 0.5) / tier.seatsPerRow;
          const angleDeg = a0 + edge + (a1 - a0 - 2 * edge) * t;
          const angle = deg2rad(angleDeg);
          const x = CENTER.x + Math.cos(angle) * radius;
          const y = CENTER.y + Math.sin(angle) * radius;
          // Seat faces the stage (the arc centre), so its long axis is radial.
          const rot = Math.round(angleDeg - 90);
          seats.push([
            tierIndex,
            section,
            row,
            seat,
            round2(x),
            round2(y),
            rot,
          ]);
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
  });

  // Normalise into a padded viewBox and re-order to the canonical
  // (tier, section, row, seat) index order the app relies on.
  const dx = MARGIN - minX;
  const dy = MARGIN - minY;
  const viewW = Math.ceil(maxX - minX + MARGIN * 2);
  const viewH = Math.ceil(maxY - minY + MARGIN * 2);
  const normalised = seats.map((s) => {
    s[4] = round2(s[4] + dx);
    s[5] = round2(s[5] + dy);
    return s;
  });
  return { seats: normalised, viewBox: [viewW, viewH] };
}

function cumulativeStarts() {
  // The render index is derived arithmetically from the seat's section/row/seat,
  // matching the generator's iteration order.
  const starts = [];
  let total = 0;
  for (const tier of TIERS) {
    starts.push(total);
    total += tier.sections * tier.rows * tier.seatsPerRow;
  }
  return { starts, total };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const { seats, viewBox } = buildSeats();
  const { total } = cumulativeStarts();

  const venue = {
    name: "虚构环形剧场 · 云雀厅",
    viewBox,
    seatSize: { w: SEAT_W, h: SEAT_H },
    totalSeats: total,
    tiers: TIERS.map((t, i) => ({
      index: i,
      key: t.key,
      name: t.name,
      prefix: t.prefix,
      sections: t.sections,
      rows: t.rows,
      seatsPerRow: t.seatsPerRow,
      color: t.color,
      seatColor: t.seatColor,
      radius0: t.radius0,
      rowGap: t.rowGap,
      arcStartDeg: t.arcStartDeg,
      arcEndDeg: t.arcEndDeg,
    })),
  };

  const geometry = {
    schema: "seat-geometry/1",
    venue: "虚构环形剧场 · 云雀厅",
    viewBox,
    seatSize: { w: SEAT_W, h: SEAT_H },
    // [tierIndex, sectionIndex, rowIndex, seatIndex, x, y, rotationDeg]
    seats,
  };

  await writeFile(
    path.join(OUT, "venue.json"),
    JSON.stringify(venue, null, 2) + "\n",
  );
  await writeFile(
    path.join(OUT, "seat-geometry.json"),
    JSON.stringify(geometry),
  );

  const bytes = (await import("node:fs")).statSync(
    path.join(OUT, "seat-geometry.json"),
  ).size;
  console.log(
    `venue: ${total} seats, viewBox ${viewBox[0]}x${viewBox[1]}, geometry ${(bytes / 1024 / 1024).toFixed(1)} MB`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
