// Lazy map chunk: scene building + the interactive chart.
// This file is fetched only when the user opens the map (via mapview.js).
//
// It deliberately contains no processing of seat arrays beyond what the
// already-built model needs: the expensive pipeline lives in map-core.js and
// is run by the worker (default) or the sync control.

import { processSeats } from "./map-core.js";

export const SVG_NS = "http://www.w3.org/2000/svg";

// Zoom scale at which each label band becomes appropriate. Band 0 = no labels.
const BAND_SCALES = [0, 0.35, 0.7, 1.4, 2.8];

export function bandForScale(scale) {
  let band = 0;
  for (let i = BAND_SCALES.length - 1; i >= 0; i--) {
    if (scale >= BAND_SCALES[i]) {
      band = i;
      break;
    }
  }
  return band;
}

export function processModel(geometryJson, venue) {
  const model = processSeats(geometryJson);
  model.venue = venue;
  return model;
}

export function attachModel(model, venue) {
  model.venue = venue;
  return model;
}

// ---- scene strings ------------------------------------------------------

export function sceneHead(model, venue) {
  const [vw, vh] = model.viewBox;
  return (
    `<svg xmlns="${SVG_NS}" viewBox="0 0 ${vw} ${vh}" width="100%" height="100%" ` +
    `preserveAspectRatio="xMidYMid meet" class="seat-map" role="img" ` +
    `aria-label="${esc(venue.name)} 排座图">` +
    `<g class="section-layer">` +
    model.sectionBoxes
      .map(
        (b) =>
          `<rect class="section-outline" x="${(b.minX - 6).toFixed(1)}" ` +
          `y="${(b.minY - 8).toFixed(1)}" width="${(b.maxX - b.minX + 12).toFixed(1)}" ` +
          `height="${(b.maxY - b.minY + 16).toFixed(1)}" rx="10"/>`,
      )
      .join("") +
    `</g><g class="seat-layer">`
  );
}

export const SCENE_TAIL = "</g></svg>";

// Seat elements [start, end) as one string. `band` selects which labels
// survive at this zoom. Pure string construction; the caller decides when to
// pay the DOM cost of inserting it.
export function seatChunk(model, venue, band, start, end) {
  const seatW = venue.seatSize.w;
  const seatH = venue.seatSize.h;
  const mask = band > 0 ? model.bandMasks[band] : null;
  const out = [];
  for (let i = start; i < end; i++) {
    const cx = model.x[i];
    const cy = model.y[i];
    const rot = model.rot[i];
    const label = mask && mask[i] ? seatLabel(model, venue, i) : "";
    out.push(
      `<g class="seat" data-i="${i}" transform="translate(${cx} ${cy}) rotate(${rot})">` +
        `<rect x="${(-seatW / 2).toFixed(2)}" y="${(-seatH / 2).toFixed(2)}" ` +
        `width="${seatW}" height="${seatH}" rx="0.9"/>` +
        (label
          ? `<text transform="rotate(${-rot})" x="0" y="${(seatH / 2 - 0.2).toFixed(2)}" ` +
            `font-size="2.2" text-anchor="middle">${label}</text>`
          : "") +
        `</g>`,
    );
  }
  return out.join("");
}

// One-shot scene: the control renderer does a single unyielding insertion.
export function buildWholeScene(model, venue, band) {
  const parts = [sceneHead(model, venue)];
  const step = 2500;
  for (let i = 0; i < model.n; i += step) {
    parts.push(seatChunk(model, venue, band, i, Math.min(i + step, model.n)));
  }
  parts.push(SCENE_TAIL);
  return parts.join("");
}

function esc(s) {
  return String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
}

function seatLabel(model, venue, i) {
  const tier = venue.tiers[model.tier[i]];
  const prefix = tier ? tier.prefix : "";
  return `${prefix}${model.section[i] + 1}-${fmt2(model.row[i] + 1)}-${fmt2(
    model.seat[i] + 1,
  )}`;
}

export function fmt2(n) {
  return n < 10 ? "0" + n : String(n);
}

// ---- chart --------------------------------------------------------------

export class SeatChart {
  constructor({ root, model, venue, signal }) {
    this.root = root;
    this.model = model;
    this.venue = venue;
    this.signal = signal || new AbortController().signal;
    this.svg = null;
    this.seatLayer = null;
    this.seatNodes = [];
    this.listeners = new Map();
    this.hovered = null;
    this.grid = buildGrid(model);
    this.view = { scale: 1, tx: model.viewBox[0] / 2, ty: model.viewBox[1] / 2 };
    this.dragging = null;
  }

  // Fresh mount: creates the SVG root, ready for appendChunk().
  mount() {
    this.root.replaceChildren();
    const holder = document.createElement("div");
    holder.className = "map-scene";
    this.root.appendChild(holder);
    holder.insertAdjacentHTML("beforeend", sceneHead(this.model, this.venue));
    this.svg = holder.querySelector("svg");
    this.seatLayer = this.svg.querySelector(".seat-layer");
    this.holder = holder;
    this.bindPointer();
    return this;
  }

  // Adopt a scene that was already inserted in one shot (control path).
  static adopt({ root, model, venue, signal }) {
    const chart = new SeatChart({ root, model, venue, signal });
    chart.svg = root.querySelector("svg");
    chart.seatLayer = chart.svg.querySelector(".seat-layer");
    chart.holder = chart.svg;
    const children = chart.seatLayer.children;
    for (let i = 0; i < children.length; i++) chart.seatNodes[i] = children[i];
    chart.bindPointer();
    chart.applyViewBox();
    return chart;
  }

  appendChunk(html, start) {
    this.seatLayer.insertAdjacentHTML("beforeend", html);
    const children = this.seatLayer.children;
    for (let i = start; i < children.length; i++) this.seatNodes[i] = children[i];
    return this;
  }

  finish() {
    this.holder.insertAdjacentHTML("beforeend", SCENE_TAIL);
    this.applyViewBox();
    return this;
  }

  // ---- check-in painting ---------------------------------------------
  // Full repaint: reconcile against the set of checked codes. Costs O(k + old),
  // where k is the number of checked seats — not O(n) over the whole chart.
  // Each code is resolved to its canonical index arithmetically, without
  // building a string per seat.
  applyAll(checkedSet) {
    if (this.checked) {
      for (const i of this.checked) {
        if (!checkedSet.has(this.codeAt(i))) {
          const node = this.seatNodes[i];
          if (node) node.classList.remove("checked");
        }
      }
    }
    this.checked = new Set();
    for (const code of checkedSet) {
      const index = this.indexForCode(code);
      if (index == null) continue;
      this.checked.add(index);
      const node = this.seatNodes[index];
      if (node) node.classList.add("checked");
    }
  }

  // Resolve "S12-08-21" to the canonical seat index using the venue index
  // arithmetic, without scanning seats. Returns null for codes not in this map.
  indexForCode(code) {
    if (typeof code !== "string") return null;
    const m = code.match(/^([A-Z])(\d{2})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const tier = this.venue.tiers.find((t) => t.prefix === m[1]);
    if (!tier) return null;
    const section = Number(m[2]);
    const row = Number(m[3]);
    const seat = Number(m[4]);
    if (section < 1 || section > tier.sections || row < 1 || row > tier.rows || seat < 1 || seat > tier.seatsPerRow) {
      return null;
    }
    let start = 0;
    for (let t = 0; t < tier.index; t++) {
      const prev = this.venue.tiers[t];
      start += prev.sections * prev.rows * prev.seatsPerRow;
    }
    return start + ((section - 1) * tier.rows + (row - 1)) * tier.seatsPerRow + (seat - 1);
  }

  // O(1) update for the common case (one check-in / undo per keystroke). The
  // store hands us the canonical seat index, so no code string is built.
  applyOne(index, checked) {
    if (!Number.isInteger(index) || index < 0) return;
    const node = this.seatNodes[index];
    if (node) node.classList.toggle("checked", checked);
    if (!this.checked) this.checked = new Set();
    if (checked) this.checked.add(index);
    else this.checked.delete(index);
  }

  codeAt(index) {
    if (index == null || index < 0 || index >= this.model.n) return null;
    const tier = this.venue.tiers[this.model.tier[index]];
    if (!tier) return null;
    // Must match seatcode.formatSeatCode exactly: every component is padded to
    // two digits, including the section.
    return `${tier.prefix}${fmt2(this.model.section[index] + 1)}-${fmt2(
      this.model.row[index] + 1,
    )}-${fmt2(this.model.seat[index] + 1)}`;
  }

  setHovered(index) {
    if (this.hovered != null) {
      const prev = this.seatNodes[this.hovered];
      if (prev) prev.classList.remove("hover");
    }
    this.hovered = index;
    if (index != null) {
      const node = this.seatNodes[index];
      if (node) node.classList.add("hover");
    }
  }

  on(name, fn) {
    this.listeners.set(name, fn);
  }

  emit(name, value) {
    const fn = this.listeners.get(name);
    if (fn) fn(value);
  }

  // ---- pointer ---------------------------------------------------------
  bindPointer() {
    const root = this.root;
    const on = (type, fn, opts) =>
      root.addEventListener(type, fn, { ...(opts || {}), signal: this.signal });

    on("pointermove", (e) => {
      if (this.dragging) {
        const rect = root.getBoundingClientRect();
        const scaleX = this.model.viewBox[0] / rect.width;
        const scaleY = this.model.viewBox[1] / rect.height;
        this.view.tx = this.dragging.tx - (e.clientX - this.dragging.x) * scaleX;
        this.view.ty = this.dragging.ty - (e.clientY - this.dragging.y) * scaleY;
        this.applyViewBox();
        return;
      }
      const point = this.toScene(e);
      if (!point) return;
      const index = hitTest(this.grid, this.model, point.x, point.y);
      if (index !== this.hovered) {
        this.setHovered(index);
        this.emit("hover", index);
      }
    });
    on("pointerleave", () => {
      this.setHovered(null);
      this.emit("hover", null);
    });
    on("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.dragging = {
        x: e.clientX,
        y: e.clientY,
        tx: this.view.tx,
        ty: this.view.ty,
      };
      root.classList.add("dragging");
      try {
        root.setPointerCapture(e.pointerId);
      } catch {
        /* pointer capture is best effort */
      }
    });
    const end = (e) => {
      if (!this.dragging) return;
      this.dragging = null;
      root.classList.remove("dragging");
      try {
        root.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };
    on("pointerup", end);
    on("pointercancel", end);
    on("click", (e) => {
      const point = this.toScene(e);
      if (!point) return;
      const index = hitTest(this.grid, this.model, point.x, point.y);
      if (index != null) this.emit("activate", index);
    });
    on(
      "wheel",
      (e) => {
        e.preventDefault();
        const point = this.toScene(e);
        if (!point) return;
        this.zoomAt(point.x, point.y, e.deltaY < 0 ? 1.18 : 1 / 1.18);
      },
      { passive: false },
    );
  }

  toScene(event) {
    if (!this.svg) return null;
    const pt = this.svg.createSVGPoint();
    pt.x = event.clientX;
    pt.y = event.clientY;
    const ctm = this.svg.getScreenCTM();
    if (!ctm) return null;
    const p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }

  zoomAt(sx, sy, factor) {
    const next = clamp(this.view.scale * factor, 0.3, 14);
    if (next === this.view.scale) return;
    const ratio = next / this.view.scale;
    this.view.tx = sx - (sx - this.view.tx) * ratio;
    this.view.ty = sy - (sy - this.view.ty) * ratio;
    this.view.scale = next;
    this.applyViewBox();
    this.emit("zoom", next);
  }

  zoomBy(factor) {
    this.zoomAt(this.view.tx, this.view.ty, factor);
  }

  resetView() {
    this.view = {
      scale: 1,
      tx: this.model.viewBox[0] / 2,
      ty: this.model.viewBox[1] / 2,
    };
    this.applyViewBox();
    this.emit("zoom", 1);
  }

  applyViewBox() {
    if (!this.svg) return;
    const w = this.model.viewBox[0] / this.view.scale;
    const h = this.model.viewBox[1] / this.view.scale;
    const x = this.view.tx - w / 2;
    const y = this.view.ty - h / 2;
    this.svg.setAttribute(
      "viewBox",
      `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}`,
    );
    this.emit("viewbox", { x, y, w, h, scale: this.view.scale });
  }

  dispose() {
    this.listeners.clear();
    this.seatNodes = [];
    this.svg = null;
    this.seatLayer = null;
  }
}

// ---- helpers ------------------------------------------------------------

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

const GRID_CELL = 18;
function buildGrid(model) {
  const gw = Math.ceil(model.viewBox[0] / GRID_CELL) + 1;
  const gh = Math.ceil(model.viewBox[1] / GRID_CELL) + 1;
  const cells = new Map();
  for (let i = 0; i < model.n; i++) {
    const gx = Math.min(gw - 1, Math.floor(model.x[i] / GRID_CELL));
    const gy = Math.min(gh - 1, Math.floor(model.y[i] / GRID_CELL));
    const key = gy * gw + gx;
    const arr = cells.get(key);
    if (arr) arr.push(i);
    else cells.set(key, [i]);
  }
  return { gw, gh, cells };
}

function hitTest(grid, model, x, y) {
  const gx = Math.min(grid.gw - 1, Math.max(0, Math.floor(x / GRID_CELL)));
  const gy = Math.min(grid.gh - 1, Math.max(0, Math.floor(y / GRID_CELL)));
  let best = null;
  let bestD2 = 2.6 * 2.6;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = gx + dx;
      const cy = gy + dy;
      if (cx < 0 || cy < 0 || cx >= grid.gw || cy >= grid.gh) continue;
      const arr = grid.cells.get(cy * grid.gw + cx);
      if (!arr) continue;
      for (let k = 0; k < arr.length; k++) {
        const i = arr[k];
        const ddx = model.x[i] - x;
        const ddy = model.y[i] - y;
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = i;
        }
      }
    }
  }
  return best;
}
