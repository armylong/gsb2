// 复核单: 持久化选中的两版 + 圈点。版本以 id 钉住, 后到的补扫不会替掉。
const KEY = "proofstation.reviews.v1";
const ACTIVE_KEY = "proofstation.active.v1";

export function loadReviews() {
  try { return JSON.parse(localStorage.getItem(KEY) || "[]"); }
  catch { return []; }
}

export function saveReviews(list) {
  localStorage.setItem(KEY, JSON.stringify(list));
}

export function upsertReview(review) {
  const list = loadReviews();
  const i = list.findIndex(r => r.id === review.id);
  if (i >= 0) list[i] = review; else list.push(review);
  saveReviews(list);
}

export function deleteReview(id) {
  saveReviews(loadReviews().filter(r => r.id !== id));
}

export function loadActive() {
  try { return JSON.parse(localStorage.getItem(ACTIVE_KEY) || "null"); }
  catch { return null; }
}
export function saveActive(state) {
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(state));
}
export function clearActive() { localStorage.removeItem(ACTIVE_KEY); }

export function newReview(leftId, rightId) {
  return {
    id: "RV-" + Date.now().toString(36).toUpperCase(),
    createdAt: new Date().toISOString(),
    leftVersion: leftId,
    rightVersion: rightId,
    spots: [], // { id, art:{x,y}, note, left:{native,covered,tileState}, right:{...} }
  };
}
