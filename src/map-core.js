// Heavy seat-map processing. This module is shared verbatim by the worker
// build and by the synchronous control build, so the only variable under test
// is *where* the work runs.
//
// Input:  geometry (already JSON.parsed) + venue metadata.
// Output: a compact, transferable model of typed arrays. No object graphs,
//         no per-seat objects, so postMessage stays cheap and honest.

const LOD_BANDS = [
  // [everyNthSeat, cellW, cellH] — labels get sparser as you zoom out.
  [0, 0, 0],
  [9, 5.6, 4.0],
  [3, 5.2, 3.6],
  [1, 4.6, 3.2],
  [1, 3.4, 2.4],
];

const now =
  typeof performance !== "undefined" && performance.now
    ? () => performance.now()
    : () => Date.now();

export function processSeats(geometry) {
  const t0 = now();
  const seats = geometry.seats;
  const n = seats.length;

  // ---- 1. Decode into typed arrays -------------------------------------
  const tier = new Uint8Array(n);
  const section = new Uint8Array(n);
  const row = new Uint16Array(n);
  const seat = new Uint16Array(n);
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const rot = new Int16Array(n);

  for (let i = 0; i < n; i++) {
    const s = seats[i];
    tier[i] = s[0];
    section[i] = s[1];
    row[i] = s[2];
    seat[i] = s[3];
    x[i] = s[4];
    y[i] = s[5];
    rot[i] = s[6];
  }
  const tDecode = now();

  // ---- 2. Section bounds (outlines + fly-to targets) --------------------
  const bounds = new Map();
  for (let i = 0; i < n; i++) {
    const key = tier[i] * 256 + section[i];
    let b = bounds.get(key);
    if (!b) {
      b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, count: 0 };
      bounds.set(key, b);
    }
    if (x[i] < b.minX) b.minX = x[i];
    if (y[i] < b.minY) b.minY = y[i];
    if (x[i] > b.maxX) b.maxX = x[i];
    if (y[i] > b.maxY) b.maxY = y[i];
    b.count++;
  }
  const sectionBoxes = [];
  for (const [key, b] of bounds) {
    sectionBoxes.push({
      tier: key >> 8,
      section: key & 255,
      minX: round1(b.minX),
      minY: round1(b.minY),
      maxX: round1(b.maxX),
      maxY: round1(b.maxY),
      count: b.count,
    });
  }
  const tSections = now();

  // ---- 3. Label placement per LOD band ---------------------------------
  // Deciding which seat labels survive at each zoom band means collision-
  // testing candidates against an occupancy grid. This is the dominant
  // processing cost of a real seating chart and the reason big maps block.
  const bandMasks = [];
  let labelTotal = 0;
  for (const [every, cellW, cellH] of LOD_BANDS) {
    const mask = new Uint8Array(n);
    if (every === 0) {
      bandMasks.push(mask);
      continue;
    }
    const gw = Math.ceil(geometry.viewBox[0] / cellW) + 1;
    const gh = Math.ceil(geometry.viewBox[1] / cellH) + 1;
    const grid = new Array(gw * gh);
    for (let i = 0; i < n; i += every) {
      const gx = Math.min(gw - 1, Math.floor(x[i] / cellW));
      const gy = Math.min(gh - 1, Math.floor(y[i] / cellH));
      const k = gy * gw + gx;
      const cell = grid[k];
      if (cell) {
        let overlaps = false;
        for (let j = 0; j < cell.length; j++) {
          const o = cell[j];
          if (Math.abs(x[o] - x[i]) < cellW && Math.abs(y[o] - y[i]) < cellH) {
            overlaps = true;
            break;
          }
        }
        if (overlaps) continue;
        cell.push(i);
      } else {
        grid[k] = [i];
      }
      mask[i] = 1;
      labelTotal++;
    }
    bandMasks.push(mask);
  }
  const tLabels = now();

  // ---- 4. Row runs (for row-hover highlight + row fly-to) ---------------
  const rowRuns = [];
  let runStart = 0;
  for (let i = 1; i <= n; i++) {
    const sameRow =
      i < n &&
      tier[i] === tier[i - 1] &&
      section[i] === section[i - 1] &&
      row[i] === row[i - 1];
    if (!sameRow) {
      if (i - runStart >= 24) rowRuns.push([runStart, i - 1]);
      runStart = i;
    }
  }
  const tRows = now();

  return {
    n,
    viewBox: geometry.viewBox,
    tier,
    section,
    row,
    seat,
    x,
    y,
    rot,
    sectionBoxes,
    bandMasks,
    rowRuns,
    labelTotal,
    timings: {
      decodeMs: round1(tDecode - t0),
      sectionsMs: round1(tSections - tDecode),
      labelsMs: round1(tLabels - tSections),
      rowsMs: round1(tRows - tLabels),
      totalMs: round1(tRows - t0),
    },
    transferables: [], // filled in by the caller from the typed arrays
  };
}

// Transfer list for postMessage: the spec transfers ArrayBuffers, not typed
// arrays, so each typed array contributes its underlying buffer.
export function transferablesOf(model) {
  const arrays = [
    model.tier,
    model.section,
    model.row,
    model.seat,
    model.x,
    model.y,
    model.rot,
    ...model.bandMasks,
  ];
  return arrays.map((a) => a.buffer);
}

function round1(n) {
  return Math.round(n * 10) / 10;
}
