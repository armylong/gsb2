// 确定性工具：同样的输入永远得到同样的输出。
// 抽签号只用于给「规则得分完全相同」的排法稳定排序，不参与任何约束。

/** 字符串 -> 32 位非负整数（FNV-1a 变体，稳定且跨平台一致） */
export function hash32(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    // FNV 质数乘法，用 Math.imul 保证 32 位整数语义
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** 由数字种子生成 [0,1) 的确定性伪随机数生成器（mulberry32） */
export function createRng(seed: number): () => number {
  let a = seed >>> 0
  return function next() {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 生成一个看起来像「抽签号」的整数（仅用于用户点骰子时填新号） */
export function drawSeed(): number {
  return 1000 + Math.floor(Math.random() * 9000)
}

/** 生成短 id（约定/组/记录用），带前缀且不依赖随机状态 */
let idSeq = 0
export function nextId(prefix: string): string {
  idSeq += 1
  return `${prefix}_${Date.now().toString(36)}_${idSeq}`
}
