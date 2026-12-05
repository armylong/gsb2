/**
 * 竞态引擎 / Toast 队列的确定性自查（不依赖浏览器与真实时钟）：
 *   npm run selfcheck
 * 用假调度器驱动，覆盖需求 4 的 last-wins / 过期通知丢弃 / 中途切换落点，
 * 以及需求 5 的重置清场（含未显示排队）与重置后恢复。
 */
import assert from 'node:assert/strict';
import { GuardedChannel, ValueTween, type Scheduler } from '../src/lib/gate';
import { ToastController, TOAST_PRESETS } from '../src/lib/toastController';
import { TIMING } from '../src/lib/timing';

let passed = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    throw error;
  }
}

/** 手动时钟：定时器与 rAF 都由 advance 驱动。 */
class FakeScheduler implements Scheduler {
  private currentTime = 0;
  private timers = new Map<number, { cb: () => void; at: number }>();
  private frames = new Map<number, (now: number) => void>();
  private nextTimerId = 1;
  private nextFrameId = 1;

  now(): number {
    return this.currentTime;
  }

  setTimeout(cb: () => void, ms: number): unknown {
    const id = this.nextTimerId++;
    this.timers.set(id, { cb, at: this.currentTime + Math.max(0, ms) });
    return id;
  }

  clearTimeout(id: unknown): void {
    this.timers.delete(id as number);
  }

  requestFrame(cb: (now: number) => void): number {
    const id = this.nextFrameId++;
    this.frames.set(id, cb);
    return id;
  }

  cancelFrame(id: number): void {
    this.frames.delete(id);
  }

  pendingTimers(): number {
    return this.timers.size;
  }

  advance(ms: number): void {
    const deadline = this.currentTime + ms;
    // 按到期时刻逐个触发；回调中新排的链式计时器（阅读→退场→下一条）
    // 只要落在预算内就会在同一轮推进中被处理。
    for (let guard = 0; guard < 500; guard += 1) {
      const next = [...this.timers.entries()]
        .map(([id, timer]) => ({ id, ...timer }))
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next || next.at > deadline) break;
      this.currentTime = next.at;
      this.timers.delete(next.id);
      next.cb();
    }
    this.currentTime = deadline;
    // 冲刷 rAF（补间测试用）；同一时刻重复帧不会到达终点，正好模拟“走到一半”。
    for (let guard = 0; guard < 2000 && this.frames.size > 0; guard += 1) {
      const callbacks = [...this.frames.values()];
      this.frames.clear();
      for (const cb of callbacks) cb(this.currentTime);
    }
  }
}

console.log('\n[1] GenerationGate：快速连点按最后代际落状态，旧通知记 stale');
{
  const sched = new FakeScheduler();
  const settles: number[] = [];
  const stales: Array<[number, number]> = [];
  const channel = new GuardedChannel(sched, {
    onSettle: (gen) => settles.push(gen),
    onStale: (stale, current) => stales.push([stale, current]),
  });

  const g1 = channel.begin(); // 开
  channel.schedule(g1, 340);
  const g2 = channel.begin(); // 关
  channel.schedule(g2, 340);
  const g3 = channel.begin(); // 开（最后操作）
  channel.schedule(g3, 340);

  assert.equal(g1, 1);
  assert.equal(g2, 2);
  assert.equal(g3, 3);
  assert.equal(sched.pendingTimers(), 3, '旧通知不应被取消，真实环境里它们会到达');

  sched.advance(340);

  assert.deepEqual(settles, [3], '只有当前代际 #3 允许结算');
  assert.deepEqual(stales, [
    [1, 3],
    [2, 3],
  ], '两个过期完成通知都应被识别并上报');
  check('三连切（开→关→开）最终只结算最后一次「开」，两条旧通知走 onStale', () => {});
}

console.log('\n[2] GenerationGate：中途切换零时长剖面 → 当前代际即时落点');
{
  const sched = new FakeScheduler();
  const events: string[] = [];
  const channel = new GuardedChannel(sched, {
    onSettle: (gen, reason) => events.push(`settle#${gen}:${reason}`),
    onStale: (stale, current) => events.push(`stale#${stale}->${current}`),
  });

  const g1 = channel.begin();
  channel.schedule(g1, 360); // 第一次展开（旧代际，稍后会被超越）
  const g2 = channel.begin();
  channel.schedule(g2, 360); // 当前展开

  sched.advance(180); // 走到一半
  const landed = channel.landCurrent('mode-switch');
  assert.equal(landed, true);
  assert.deepEqual(events, ['settle#2:mode-switch']);

  sched.advance(500); // 旧代际 #1 的通知到达
  assert.deepEqual(events, ['settle#2:mode-switch', 'stale#1->2']);
  assert.equal(sched.pendingTimers(), 0);
  check('landCurrent 取消当前代际通知并以 mode-switch 落点，旧代际仍被守卫拦截', () => {});
}

console.log('\n[3] GenerationGate：invalidate 取消全部待发通知');
{
  const sched = new FakeScheduler();
  let settled = 0;
  const channel = new GuardedChannel(sched, { onSettle: () => (settled += 1) });
  const g = channel.begin();
  channel.schedule(g, 100);
  channel.invalidate();
  sched.advance(200);
  assert.equal(settled, 0);
  assert.equal(sched.pendingTimers(), 0);
  check('重置 / 卸载后没有任何完成回调能写状态', () => {});
}

console.log('\n[4] ToastController：阅读时长两边一致（5200ms），读完后退场再推进');
{
  const sched = new FakeScheduler();
  const advances: Array<[string | null, string | null]> = [];
  const controller = new ToastController(
    sched,
    { readMs: TIMING.full.toastReadMs, exitMs: TIMING.full.toastExitMs },
    { onAdvance: (from, to) => advances.push([from?.title ?? null, to?.title ?? null]) },
  );

  controller.enqueue(TOAST_PRESETS[0]); // 保存成功
  let snap = controller.getSnapshot();
  assert.equal(snap.active?.title, '保存成功');
  assert.equal(snap.phase, 'visible');

  sched.advance(5199);
  assert.equal(controller.getSnapshot().phase, 'visible', '未满 5.2s 不应退场');
  sched.advance(1); // 5200 到 → 开始退场（exit 220ms）
  assert.equal(controller.getSnapshot().phase, 'exiting');
  sched.advance(219);
  assert.equal(controller.getSnapshot().phase, 'exiting', '退场未结束');
  sched.advance(1);
  snap = controller.getSnapshot();
  assert.equal(snap.rendered, null);
  assert.equal(snap.phase, 'idle');
  assert.deepEqual(advances, [['保存成功', null]]);
  check('提示在 5200ms 阅读 + 220ms 退场后才清空，阅读时间未被压缩', () => {});
}

console.log('\n[5] ToastController：连发三条排队，按顺序推进');
{
  const sched = new FakeScheduler();
  const controller = new ToastController(sched, { readMs: 100, exitMs: 10 });
  controller.enqueue({ title: 'A', body: '', tone: 'info' });
  controller.enqueue({ title: 'B', body: '', tone: 'info' });
  controller.enqueue({ title: 'C', body: '', tone: 'info' });

  assert.equal(controller.getSnapshot().active?.title, 'A');
  assert.deepEqual(controller.getSnapshot().waiting.map((m) => m.title), ['B', 'C']);

  sched.advance(110); // A 读完 + 退场
  assert.equal(controller.getSnapshot().active?.title, 'B');
  assert.deepEqual(controller.getSnapshot().waiting.map((m) => m.title), ['C']);

  sched.advance(110);
  assert.equal(controller.getSnapshot().active?.title, 'C');
  sched.advance(110);
  assert.equal(controller.getSnapshot().active, null);
  assert.equal(controller.getSnapshot().waiting.length, 0);
  check('队列 FIFO 推进，每条都获得完整阅读时长', () => {});
}

console.log('\n[6] ToastController：重置清掉展示 + 排队 + 计时器，之后可立即恢复');
{
  const sched = new FakeScheduler();
  let resets = 0;
  const controller = new ToastController(
    sched,
    { readMs: 5200, exitMs: 220 },
    { onReset: () => (resets += 1) },
  );
  controller.enqueue({ title: '正在看', body: '', tone: 'success' });
  controller.enqueue({ title: '还没显示 1', body: '', tone: 'info' });
  controller.enqueue({ title: '还没显示 2', body: '', tone: 'warning' });
  sched.advance(5200); // 第一条进入退场
  assert.equal(controller.getSnapshot().phase, 'exiting');

  controller.reset();
  assert.equal(resets, 1);
  const snap = controller.getSnapshot();
  assert.equal(snap.rendered, null);
  assert.equal(snap.active, null);
  assert.equal(snap.waiting.length, 0);
  assert.equal(sched.pendingTimers(), 0, '阅读 / 退场计时器必须全部取消');

  sched.advance(10000); // 即使时间流逝，旧消息也不能弹出
  assert.equal(controller.getSnapshot().rendered, null);

  controller.enqueue({ title: '重置后的新提示', body: '', tone: 'success' });
  assert.equal(controller.getSnapshot().active?.title, '重置后的新提示');
  check('重置连未显示的排队一并处理，且重置后功能立即恢复', () => {});
}

console.log('\n[7] ToastController：退场中途切到减少剖面 → 立即完成落点');
{
  const sched = new FakeScheduler();
  const controller = new ToastController(sched, { readMs: 100, exitMs: 220 });
  controller.enqueue({ title: 'T', body: '', tone: 'info' });
  sched.advance(100); // 开始退场，exit 计时器还有 220ms
  assert.equal(controller.getSnapshot().phase, 'exiting');
  controller.applyProfile('reduced');
  assert.equal(controller.getSnapshot().phase, 'idle');
  assert.equal(controller.getSnapshot().rendered, null);
  sched.advance(500);
  assert.equal(controller.getSnapshot().rendered, null);
  check('提示退场中途切换减少动态时即时移除，无残留计时器', () => {});
}

console.log('\n[8] ValueTween：补间中途切零时长剖面 → 落终点（mode-switch），可重播');
{
  const sched = new FakeScheduler();
  const settles: Array<{ target: number; reason: string }> = [];
  let lastValue = 0;
  const tween = new ValueTween(sched, {
    durationFor: (p) => TIMING[p].probeTravelMs,
    onUpdate: (v) => (lastValue = v),
    onSettle: (info) => settles.push({ target: info.target, reason: info.reason }),
  });

  tween.runTo(1, 'full');
  sched.advance(500); // 1.6s 补间走到约 31%（rAF 同帧冲刷不推进时间）
  assert.ok(tween.isRunning, '补间应仍在进行');
  const landed = tween.applyProfile('reduced');
  assert.equal(landed, true);
  assert.equal(lastValue, 1, '视觉值应直接到终点');
  assert.deepEqual(settles, [{ target: 1, reason: 'mode-switch' }]);

  // 之后再播放（reduced 剖面）应即时完成
  tween.runTo(1, 'reduced');
  sched.advance(10);
  assert.deepEqual(settles.at(-1), { target: 1, reason: 'instant' });
  check('探针中途切换有明确落点，切换后重播照常工作', () => {});
}

console.log(`\n✅ 引擎自查全部通过：${passed} 组断言场景`);
