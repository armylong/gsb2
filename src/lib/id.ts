let counter = 0;

/** 生成短 id，带前缀便于辨认 */
export function uid(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
}
