import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClickGuard, StampGestureMachine, type PointerSample } from './StampGestureMachine'

function sample(over: Partial<PointerSample> = {}): PointerSample {
  return { pointerId: 1, pointerType: 'touch', button: 0, x: 100, y: 100, ...over }
}

interface HookDeps {
  longPressMs?: () => number
  hitOption?: (x: number, y: number) => string | null
  isWithinKeepRegion?: (x: number, y: number) => boolean
}

function setup(deps: HookDeps = {}) {
  const onLongPress = vi.fn()
  const onPick = vi.fn()
  const onCancel = vi.fn()
  const onAbort = vi.fn()
  const onTapRelease = vi.fn()
  const onMenuStay = vi.fn()
  const onHighlight = vi.fn()
  const onPressStart = vi.fn()
  const hitOption = vi.fn(deps.hitOption ?? (() => null))
  const isWithinKeepRegion = vi.fn(deps.isWithinKeepRegion ?? (() => true))
  const machine = new StampGestureMachine({
    longPressMs: deps.longPressMs ?? (() => 400),
    moveSlop: () => 12,
    hitOption,
    isWithinKeepRegion,
    onLongPress,
    onPick,
    onCancel,
    onAbort,
    onTapRelease,
    onMenuStay,
    onHighlight,
    onPressStart,
  })
  return {
    machine,
    fns: { onLongPress, onPick, onCancel, onAbort, onTapRelease, onMenuStay, onHighlight, onPressStart, hitOption, isWithinKeepRegion },
  }
}

describe('StampGestureMachine —— 短按 / 长按互斥', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('短按在阈值前松手：只走 tap-release，不打开选择、不武装 click 抑制', () => {
    const { machine, fns } = setup()
    machine.down(sample())
    vi.advanceTimersByTime(120)
    machine.up(sample())

    expect(fns.onTapRelease).toHaveBeenCalledTimes(1)
    expect(fns.onLongPress).not.toHaveBeenCalled()
    expect(machine.phase).toBe('idle')
    expect(machine.guard.consume()).toBeNull()
  })

  it('长按达到阈值才触发一次 onLongPress', () => {
    const { machine, fns } = setup()
    machine.down(sample())
    vi.advanceTimersByTime(399)
    expect(fns.onLongPress).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fns.onLongPress).toHaveBeenCalledTimes(1)
    expect(machine.phase).toBe('menu')
    // 再等很久也不会重复触发
    vi.advanceTimersByTime(2000)
    expect(fns.onLongPress).toHaveBeenCalledTimes(1)
  })

  it('长按时长在按下时读取，可按页设置边界', () => {
    const { machine, fns } = setup({ longPressMs: () => 150 })
    machine.down(sample())
    vi.advanceTimersByTime(149)
    expect(fns.onLongPress).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fns.onLongPress).toHaveBeenCalledTimes(1)
  })

  it('长按后在选项上松手 → onPick，并武装携带 gestureId 的 click 抑制', () => {
    const { machine, fns } = setup({ hitOption: () => 'tongguo' })
    machine.down(sample())
    vi.advanceTimersByTime(400)
    machine.move(sample({ x: 120, y: 110 }))
    expect(fns.onHighlight).toHaveBeenLastCalledWith('tongguo', expect.any(Object))
    machine.up(sample({ x: 120, y: 110 }))

    expect(fns.onPick).toHaveBeenCalledTimes(1)
    const pickArg = fns.onPick.mock.calls[0][0]
    expect(pickArg).toBe('tongguo')
    // 尾巴 click 被消费一次，拿到手势 id；第二次消费为空
    expect(machine.guard.consume()).toBe(fns.onPick.mock.calls[0][1].id)
    expect(machine.guard.consume()).toBeNull()
    expect(machine.phase).toBe('idle')
  })

  it('长按后在保持区域内（未命中选项）松手 → onMenuStay，面板保留语义', () => {
    const { machine, fns } = setup()
    machine.down(sample())
    vi.advanceTimersByTime(400)
    machine.up(sample())
    expect(fns.onMenuStay).toHaveBeenCalledTimes(1)
    expect(fns.onPick).not.toHaveBeenCalled()
    expect(machine.guard.consume()).not.toBeNull()
  })

  it('长按后在保持区域外松手 → cancel-outside', () => {
    const { machine, fns } = setup({ isWithinKeepRegion: () => false })
    machine.down(sample())
    vi.advanceTimersByTime(400)
    machine.up(sample({ x: 900, y: 900 }))
    expect(fns.onCancel).toHaveBeenCalledWith('cancel-outside', expect.any(Object))
    expect(fns.onPick).not.toHaveBeenCalled()
  })
})

describe('StampGestureMachine —— 滚动 / 取消 / 失焦收口', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('阈值前移动超过 slop → abort-move，且长按定时器被清除（之后不再开选择）', () => {
    const { machine, fns } = setup()
    machine.down(sample())
    machine.move(sample({ x: 100 + 20, y: 100 }))
    expect(fns.onAbort).toHaveBeenCalledWith('abort-move', expect.any(Object))
    expect(machine.phase).toBe('idle')
    vi.advanceTimersByTime(2000)
    expect(fns.onLongPress).not.toHaveBeenCalled()
  })

  it('移动在 slop 内不中止，阈值到了仍正常长按', () => {
    const { machine, fns } = setup()
    machine.down(sample())
    machine.move(sample({ x: 105, y: 103 }))
    expect(fns.onAbort).not.toHaveBeenCalled()
    vi.advanceTimersByTime(400)
    expect(fns.onLongPress).toHaveBeenCalledTimes(1)
  })

  it('阈值前 pointercancel → onAbort(pointer-cancel)；长按后 pointercancel → onCancel(pointer-cancel)', () => {
    const a = setup()
    a.machine.down(sample())
    a.machine.cancel(sample())
    expect(a.fns.onAbort).toHaveBeenCalledWith('pointer-cancel', expect.any(Object))

    const b = setup()
    b.machine.down(sample())
    vi.advanceTimersByTime(400)
    b.machine.cancel(sample())
    expect(b.fns.onCancel).toHaveBeenCalledWith('pointer-cancel', expect.any(Object))
    expect(b.fns.onLongPress).toHaveBeenCalledTimes(1)
  })

  it('window blur 在 holding / menu 两个阶段分别走 abort / cancel', () => {
    const a = setup()
    a.machine.down(sample())
    a.machine.blur()
    expect(a.fns.onAbort).toHaveBeenCalledWith('blur', expect.any(Object))

    const b = setup()
    b.machine.down(sample())
    vi.advanceTimersByTime(400)
    b.machine.blur()
    expect(b.fns.onCancel).toHaveBeenCalledWith('blur', expect.any(Object))
  })

  it('非本指针的事件被忽略', () => {
    const { machine, fns } = setup()
    machine.down(sample({ pointerId: 1 }))
    machine.move(sample({ pointerId: 2, x: 500, y: 500 }))
    machine.up(sample({ pointerId: 2 }))
    expect(fns.onAbort).not.toHaveBeenCalled()
    expect(fns.onTapRelease).not.toHaveBeenCalled()
    // 原指针正常短按
    machine.up(sample({ pointerId: 1 }))
    expect(fns.onTapRelease).toHaveBeenCalledTimes(1)
  })

  it('鼠标右键 / 非主键按下被忽略', () => {
    const { machine, fns } = setup()
    machine.down(sample({ button: 2 }))
    expect(machine.phase).toBe('idle')
    expect(fns.onPressStart).not.toHaveBeenCalled()
  })

  it('同一按钮已有手势时，第二根手指的按下被忽略', () => {
    const { machine, fns } = setup()
    machine.down(sample({ pointerId: 1 }))
    machine.down(sample({ pointerId: 2 }))
    expect(fns.onPressStart).toHaveBeenCalledTimes(1)
    expect(machine.session?.pointerId).toBe(1)
  })

  it('dispose 清理定时器并回到 idle', () => {
    const { machine, fns } = setup()
    machine.down(sample())
    machine.dispose()
    vi.advanceTimersByTime(1000)
    expect(fns.onLongPress).not.toHaveBeenCalled()
    expect(machine.phase).toBe('idle')
  })
})

describe('ClickGuard', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('未武装时 consume 返回 null', () => {
    const g = new ClickGuard(() => Date.now())
    expect(g.consume()).toBeNull()
  })

  it('时间窗内 consume 返回上下文且只生效一次', () => {
    const g = new ClickGuard(() => Date.now(), 700)
    g.arm(42)
    expect(g.consume()).toBe(42)
    expect(g.consume()).toBeNull()
  })

  it('超过 TTL 后不再抑制', () => {
    const now = vi.fn(() => 0)
    const g = new ClickGuard(now, 700)
    g.arm(7)
    now.mockReturnValue(800)
    expect(g.consume()).toBeNull()
  })
})
