let counter = 0

/** Instance nonce minted once per mounted / swapped frame; never reused. */
export function nextInstanceId(now: number = Date.now()): string {
  counter += 1
  const random = Math.random().toString(36).slice(2, 8)
  return `ex-${now.toString(36)}-${counter}-${random}`
}

/** For tests: resets the monotonic part of the nonce. */
export function resetInstanceCounter(): void {
  counter = 0
}

/** Retired ids are kept (bounded) so a stale report can be explained in the UI. */
export class RetiredInstances {
  private entries: string[] = []

  add(id: string): void {
    this.entries.push(id)
    if (this.entries.length > 24) this.entries.shift()
  }

  has(id: string): boolean {
    return this.entries.includes(id)
  }

  ids(): readonly string[] {
    return this.entries
  }
}
