import { describe, expect, it } from 'vitest'
import {
  clamp,
  logGridCeil,
  logGridFloor,
  niceLinearStep,
  roundToPrecision,
  snapToStep,
  stepForPrecision,
} from '../src/lib/math'

describe('math', () => {
  it('观察精度对应 10 的负幂步长', () => {
    expect(stepForPrecision(0)).toBe(1)
    expect(stepForPrecision(2)).toBe(0.01)
    expect(stepForPrecision(6)).toBe(0.000001)
  })

  it('按精度舍入且规避 1.005 类二进制误差', () => {
    expect(roundToPrecision(1.005, 2)).toBe(1.01)
    expect(roundToPrecision(12.3456, 2)).toBe(12.35)
    expect(roundToPrecision(-0.0042, 3)).toBe(-0.004)
  })

  it('吸附到步长网格', () => {
    expect(snapToStep(12.34, 0.1)).toBe(12.3)
    expect(snapToStep(12.36, 0.1)).toBe(12.4)
    expect(snapToStep(47, 10)).toBe(50)
  })

  it('好看的线性步长落在 1/2/5 系列', () => {
    expect(niceLinearStep(100, 8)).toBe(20)
    expect(niceLinearStep(9, 8)).toBe(2)
    expect(niceLinearStep(0.7, 8)).toBe(0.1)
  })

  it('clamp 闭区间', () => {
    expect(clamp(5, 0, 10)).toBe(5)
    expect(clamp(-1, 0, 10)).toBe(0)
    expect(clamp(11, 0, 10)).toBe(10)
  })

  it('对数 1..9 网格的上下邻点', () => {
    expect(logGridCeil(2.3)).toBe(3)
    expect(logGridCeil(9.5)).toBe(10)
    expect(logGridFloor(2.3)).toBe(2)
    expect(logGridFloor(10)).toBe(10)
    expect(logGridFloor(0.95)).toBe(9e-1)
    expect(logGridCeil(0.095)).toBe(0.1)
  })
})
