/**
 * Deep copy plain layout data. Everything stored in the layout (items, groups,
 * patches, operations) is JSON-shaped, and Vue's reactive proxies cannot be
 * passed to structuredClone, so a JSON round-trip is the safe common path.
 */
export function clone<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}
