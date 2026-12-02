/**
 * 竞态安全引擎的确定性自查（不依赖浏览器 / 网络）。
 * 运行：npm run selfcheck
 *
 * 覆盖需求 4 / 5 的核心不变量：
 * 1. 同一通道快速多次操作：只有最后一代的完成通知能结算，旧通知全部走 onStale；
 * 2. 不同通道（不同手风琴条目）互不影响；
 * 3. invalidateAll（重置）取消所有未触发通知；
 * 4. ValueTween 动画中途切换到 reduced：立即按目标落点并以 mode-switch 结算；
 * 5. Toast 队列：入队 / 提升 / 关闭 / reset 会清掉尚未显示的排队消息。
 */

import { GenerationGate, ValueTween, type Scheduler, type TimerHandle } from '../src/engine/gate';
import { toastQueueReducer, INITIAL_TOAST_QUEUE } from '../src/engine/toastQueue';

let failures = 0;
function assert(condition: boolean, message: string): void {
  if (condition) {
    console.log(`  ✓ ${message}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${message}`);
  }
}

class FakeScheduler implements Scheduler {
  nowMs = 0;
  private timers = new Map<number, { cb: () => void; runAt: number }>();
  private frames = new Map<number, (now: number) => void>();
  private nextId = 1;

  now(): number {
    return this.nowMs;
  }

  setTimeout(cb: () => void, ms: number): TimerHandle {
    const id = this.nextId++;
    this.timers.set(id, { cb, runAt: this.nowMs + Math.max(0, ms) });
    return id as unknown as TimerHandle;
  }

  clearTimeout(id: TimerHandle): void {
    this.timers.delete(id as unknown as number);
  }

  requestFrame(cb: (now: number) => void): number {
    const id = this.nextId++;
    this.frames.set(id, cb);
    return id;
  }

  cancelFrame(id: number): void {
    this.frames.delete(id);
  }

  /** 推进时钟并执行所有到期定时器 */
  advanceTimers(ms: number): void {
    this.nowMs += ms;
    const due = [...this.timers.entries()]
      .filter(([, timer]) => timer.runAt <= this.nowMs)
      .sort((a, b) => a[1].runAt - b[1].runAt);
    for (const [id, timer] of due) {
      if (!this.timers.has(id)) continue;
      this.timers.delete(id);
      timer.cb();
    }
  }

  /** 执行一帧 rAF 回调（补间会自行注册下一帧） */
  pumpFrame(): void {
    const callbacks = [...this.frames.values()];
    this.frames.clear();
    for (const cb of callbacks) cb(this.nowMs);
  }

  /** 连续推进 + 泵帧直到补间结束或超过上限 */
  runFrames(durationMs: number, stepMs = 16): void {
    let elapsed = 0;
    while (elapsed < durationMs + stepMs) {
      this.nowMs += stepMs;
      elapsed += stepMs;
      this.pumpFrame();
    }
  }
}

function testGateRace(): void {
  console.log('\n[1] GenerationGate 同通道连点 / 反向');
  const sched = new FakeScheduler();
  const gate = new GenerationGate(sched);
  const events: string[] = [];

  const token1 = gate.begin('faq-motion');
  gate.notifyAfter('faq-motion', 340, {
    token: token1,
    onSettle: (t) => events.push(`settle-faq1-${t}`),
    onStale: (s, c) => events.push(`stale-faq1-${s}>${c}`),
  });
  const token2 = gate.begin('faq-motion');
  gate.notifyAfter('faq-motion', 340, {
    token: token2,
    onSettle: (t) => events.push(`settle-faq1-${t}`),
    onStale: (s, c) => events.push(`stale-faq1-${s}>${c}`),
  });
  const token3 = gate.begin('faq-motion');
  gate.notifyAfter('faq-motion', 340, {
    token: token3,
    onSettle: (t) => events.push(`settle-faq1-${t}`),
    onStale: (s, c) => events.push(`stale-faq1-${s}>${c}`),
  });

  // 另一个条目通道独立
  const tokenOther = gate.begin('faq-race');
  gate.notifyAfter('faq-race', 100, {
    token: tokenOther,
    onSettle: (t) => events.push(`settle-faq2-${t}`),
  });

  assert(token1 === 1 && token2 === 2 && token3 === 3, '连续 begin 令牌递增 1→2→3');

  sched.advanceTimers(400);

  assert(events.includes('settle-faq2-1'), '不同条目通道的通知正常结算');
  assert(events.includes('stale-faq1-1>3'), '第一代完成通知被标记为过期 1→3');
  assert(events.includes('stale-faq1-2>3'), '第二代完成通知被标记为过期 2→3');
  assert(events.filter((e) => e.startsWith('settle-faq1-')).length === 1, '同通道只有最后一代结算一次');
  assert(events.includes('settle-faq1-3'), '最后一次操作（令牌 3）的落点结算生效');
}

function testGateReset(): void {
  console.log('\n[2] GenerationGate.invalidateAll 重置取消未触发通知');
  const sched = new FakeScheduler();
  const gate = new GenerationGate(sched);
  let settled = 0;
  const token = gate.begin('view');
  gate.notifyAfter('view', 500, { token, onSettle: () => (settled += 1) });
  gate.invalidateAll();
  sched.advanceTimers(1000);
  assert(settled === 0, '重置后所有未触发完成通知被取消，不会再写状态');
  assert(gate.current('view') === token + 1, '重置后代际递增，旧令牌永远过期');
}

function testTweenMidSwitch(): void {
  console.log('\n[3] ValueTween 中途切换到 reduced 即时落点');
  const sched = new FakeScheduler();
  const settles: Array<{ reason: string; target: number }> = [];
  const tween = new ValueTween(sched, {
    durationFor: (p) => (p === 'full' ? 1000 : 0),
    onSettle: (info) => settles.push({ reason: info.reason, target: info.target }),
  });

  tween.runTo(1, 'full');
  sched.nowMs = 300;
  sched.pumpFrame(); // 约 30% 进度，仍在运行
  assert(tween.isRunning, '300ms 时补间仍在进行');
  assert(tween.currentValue > 0.5 && tween.currentValue < 0.75, `进度约为缓动后 0.66（实际 ${tween.currentValue.toFixed(2)}）`);

  const landed = tween.applyProfile('reduced');
  assert(landed === true, '切换到零时长剖面时返回提前落点');
  assert(!tween.isRunning, '落点后补间结束');
  assert(Math.abs(tween.currentValue - 1) < 1e-9, '当前操作明确落在目标终点 value=1');
  assert(settles.length === 1 && settles[0]!.reason === 'mode-switch' && settles[0]!.target === 1,
    '以 mode-switch 原因结算且目标为 1');

  // 切换之后再播放（reduced）应即时结算
  settles.length = 0;
  tween.runTo(1, 'reduced');
  sched.advanceTimers(0); // 零时长走 setTimeout(0)
  assert(settles.length === 1 && settles[0]!.reason === 'instant', '新剖面下重播为即时结算');
}

function testTweenFullComplete(): void {
  console.log('\n[4] ValueTween 完整播放正常完成');
  const sched = new FakeScheduler();
  const settles: string[] = [];
  const tween = new ValueTween(sched, {
    durationFor: () => 320,
    onSettle: (info) => settles.push(info.reason),
  });
  tween.runTo(1, 'full');
  sched.runFrames(320, 16);
  assert(settles.length === 1 && settles[0] === 'complete', '完整动画以 complete 结算一次');
  assert(Math.abs(tween.currentValue - 1) < 1e-9, '最终值为 1');
}

function testToastQueue(): void {
  console.log('\n[5] Toast 队列与重置清场');
  let state = INITIAL_TOAST_QUEUE;
  const msg = (title: string) => ({ title, body: 'body', tone: 'info' as const });

  state = toastQueueReducer(state, { type: 'enqueue', message: msg('第一条') });
  assert(state.active?.title === '第一条', '第一条立即展示');
  state = toastQueueReducer(state, { type: 'enqueue', message: msg('第二条') });
  state = toastQueueReducer(state, { type: 'enqueue', message: msg('第三条') });
  assert(state.waiting.length === 2, '后续两条进入排队（尚未显示）');

  state = toastQueueReducer(state, { type: 'advance' });
  assert(state.active?.title === '第二条' && state.waiting.length === 1, '读完后队首提升');
  state = toastQueueReducer(state, { type: 'dismiss', id: state.active!.id });
  assert(state.active?.title === '第三条', '手动关闭当前条后提升下一条');

  // 再制造排队后重置：未显示的必须一并消失
  state = toastQueueReducer(state, { type: 'enqueue', message: msg('第四条') });
  state = toastQueueReducer(state, { type: 'enqueue', message: msg('第五条') });
  assert(state.active?.title === '第三条' && state.waiting.length === 2, '重置前：展示第三条 + 排队两条');
  state = toastQueueReducer(state, { type: 'reset' });
  assert(state.active === null && state.waiting.length === 0, '重置清空正在展示与所有未显示排队消息');
  assert(state.nextId > 5, 'id 计数器保留，不影响新消息唯一性');

  // 重置后立即可用
  state = toastQueueReducer(state, { type: 'enqueue', message: msg('重置后新消息') });
  assert(state.active?.title === '重置后新消息', '重置后提示功能立即恢复');
}

testGateRace();
testGateReset();
testTweenMidSwitch();
testTweenFullComplete();
testToastQueue();

console.log(`\n${failures === 0 ? '✅ 全部自查通过' : `❌ ${failures} 项断言失败`}`);
if (failures > 0) {
  throw new Error(`selfcheck failed with ${failures} failures`);
}
