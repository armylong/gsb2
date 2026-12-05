import { describe, expect, it } from 'vitest'
import {
  buildExerciseHash,
  isExerciseToHost,
  isHostToExercise,
  readBootstrap,
  type ExerciseToHost,
  type HostToExercise,
} from '../../src/protocol'

const instanceId = 'ex-abc-1'

function height(over: Partial<ExerciseToHost> = {}): unknown {
  return {
    channel: 'embedded-exercise',
    v: 1,
    type: 'exercise:height',
    instanceId,
    height: 320,
    ...over,
  }
}

describe('message validation', () => {
  it('accepts a well-formed height report', () => {
    expect(isExerciseToHost(height())).toBe(true)
  })

  it('rejects reports with the wrong channel, version, or shape', () => {
    expect(isExerciseToHost(height({ channel: 'other' as never }))).toBe(false)
    expect(isExerciseToHost(height({ v: 2 as never }))).toBe(false)
    expect(isExerciseToHost(height({ instanceId: '' }))).toBe(false)
    expect(isExerciseToHost(height({ height: -1 }))).toBe(false)
    expect(isExerciseToHost(height({ height: Number.NaN }))).toBe(false)
    expect(isExerciseToHost(height({ height: 10_000_000 }))).toBe(false)
    expect(isExerciseToHost({ type: 'exercise:height' })).toBe(false)
    expect(isExerciseToHost('exercise:height')).toBe(false)
  })

  it('accepts status and exit messages', () => {
    const status = { channel: 'embedded-exercise', v: 1, type: 'exercise:status', instanceId, state: 'ready' }
    const exit = { channel: 'embedded-exercise', v: 1, type: 'exercise:exit', instanceId, direction: 'next' }
    expect(isExerciseToHost(status)).toBe(true)
    expect(isExerciseToHost(exit)).toBe(true)
    expect(isExerciseToHost({ ...status, state: 'finished' })).toBe(false)
    expect(isExerciseToHost({ ...exit, direction: 'up' })).toBe(false)
  })

  it('accepts host hello and rejects forged-report messages without a target id', () => {
    const hello = { channel: 'embedded-exercise', v: 1, type: 'host:hello', instanceId }
    const forged = { channel: 'embedded-exercise', v: 1, type: 'host:debug-report', instanceId, height: 900 }
    expect(isHostToExercise(hello)).toBe(true)
    expect(isHostToExercise(forged)).toBe(false)
    expect(isHostToExercise({ ...forged, forgeInstanceId: 'ex-other' })).toBe(true)
  })
})

describe('bootstrap hash', () => {
  it('round-trips the instance id, host origin and path', () => {
    const hash = buildExerciseHash('ex-1', 'http://localhost:5173', '/index.html', true)
    const boot = readBootstrap(hash)
    expect(boot).toEqual({
      instanceId: 'ex-1',
      hostOrigin: 'http://localhost:5173',
      hostPath: '/index.html',
      debug: true,
    })
  })

  it('returns null when the exercise was opened directly', () => {
    expect(readBootstrap('')).toBeNull()
    expect(readBootstrap('#')).toBeNull()
    expect(readBootstrap('#host=%2Findex.html')).toBeNull()
  })
})
