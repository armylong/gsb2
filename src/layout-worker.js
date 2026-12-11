// Module worker for seat-map processing.
//
// It parses the geometry text itself (JSON.parse is a large part of the map
// cost) and runs the exact same processSeats() the control build uses. Only a
// compact typed-array model is posted back, with the arrays transferred.

import { processSeats, transferablesOf } from "./map-core.js";

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.kind !== "process" || typeof data.text !== "string") return;
  try {
    const t0 = performance.now();
    const geometry = JSON.parse(data.text);
    const model = processSeats(geometry);
    const payload = {
      n: model.n,
      viewBox: model.viewBox,
      tier: model.tier,
      section: model.section,
      row: model.row,
      seat: model.seat,
      x: model.x,
      y: model.y,
      rot: model.rot,
      sectionBoxes: model.sectionBoxes,
      bandMasks: model.bandMasks,
      rowRuns: model.rowRuns,
      labelTotal: model.labelTotal,
      timings: model.timings,
      workerTotalMs: Math.round((performance.now() - t0) * 10) / 10,
    };
    self.postMessage({ kind: "done", model: payload }, transferablesOf(payload));
  } catch (err) {
    self.postMessage({ kind: "done", error: String((err && err.message) || err) });
  }
});
