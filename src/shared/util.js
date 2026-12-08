export function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `x-${Math.random().toString(16).slice(2)}-${Date.now().toString(16)}`;
}

export function nowAbs() {
  return performance.timeOrigin + performance.now();
}

export function entryAbs(entry) {
  return performance.timeOrigin + entry.startTime;
}

export function capPush(list, item, limit) {
  list.push(item);
  if (list.length > limit) list.splice(0, list.length - limit);
}

export function toPlain(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function round(value, digits = 2) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function safeSessionStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function storageGet(key) {
  try {
    return safeSessionStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function storageSet(key, value) {
  try {
    safeSessionStorage()?.setItem(key, value);
  } catch {
    /* 配额满时放弃持久化；当前文档内归档仍可读 */
  }
}
