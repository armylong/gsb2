import { RehearsalEngine } from '../engine'

export interface FakeWall {
  now: number
}

/**
 * Advance a fake wall clock in realistic animation frames, feeding each frame
 * to the engine. Returns the new wall time.
 */
export function play(
  engine: RehearsalEngine,
  wall: FakeWall,
  durationMs: number,
  frameMs = 250,
): number {
  let remaining = durationMs
  while (remaining > 0) {
    const step = Math.min(frameMs, remaining)
    wall.now += step
    engine.tick(wall.now)
    remaining -= step
  }
  return wall.now
}

export function makeWall(now = 0): FakeWall {
  return { now }
}
