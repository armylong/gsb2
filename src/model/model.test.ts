import { describe, expect, it } from 'vitest';
import {
  addWaypoint,
  historyReducer,
  initHistory,
  removeExit,
  setFormationPosition,
} from './edit';
import { buildExportText } from './export';
import { directionWord, v } from './geometry';
import { createSampleRoutine } from './sample';
import { buildTimeline, dancerRoute, resolveFormation } from './timeline';

describe('内置示例时间线', () => {
  it('三遍副歌各自拍平,帧数一致', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    // 每遍:F1 保持 4 + S1 移动 4 + F2 保持 4 + S2 移动 4 + F3 保持 4 = 20
    expect(tl.frames.filter((f) => f.passId === 'P1')).toHaveLength(20);
    expect(tl.frames.filter((f) => f.passId === 'P2')).toHaveLength(20);
    expect(tl.frames.filter((f) => f.passId === 'P3')).toHaveLength(20);
  });

  it('起始队形保持帧里所有有站位的人都在台上', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    const first = tl.frames[0];
    for (const d of routine.dancers) {
      expect(first.dancers[d.id].status).toBe('on');
      expect(first.dancers[d.id].pos).not.toBeNull();
    }
  });

  it('S1 直穿能标出 A/C 这对冲突及所在段、所在拍', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    const s1 = tl.conflicts.filter((c) => c.segmentId === 'S1' && c.passId === 'P1');
    expect(s1.length).toBeGreaterThan(0);
    const pair = s1[0];
    expect([pair.a, pair.b].sort()).toEqual(['A', 'C']);
    // 对穿在第 2 拍相遇
    expect(pair.beatInSegment).toBe(2);
  });

  it('示例只在 S1 直穿处产生冲突,S2 全程干净', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    // P1 没有任何进出场特殊安排,冲突只应来自 S1
    const p1 = tl.conflicts.filter((c) => c.passId === 'P1');
    expect(p1.every((c) => c.segmentId === 'S1')).toBe(true);
    expect(new Set(p1.map((c) => [c.a, c.b].sort().join('|')))).toEqual(new Set(['A|C']));
    expect(tl.conflicts.filter((c) => c.segmentId === 'S2')).toHaveLength(0);
  });

  it('P3 缺入口:F 退场后目标队形仍有位置,拍表给出缺入口警告', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    const w = tl.warnings.find((x) => x.kind === 'missing-entry' && x.dancerId === 'F' && x.passId === 'P3');
    expect(w).toBeDefined();
    expect(w!.segmentId).toBe('S2');
    // F 在 S2 的移动帧里全程台下
    const fOff = tl.frames.filter(
      (f) => f.passId === 'P3' && f.segmentId === 'S2' && f.kind === 'move',
    );
    expect(fOff.every((f) => f.dancers.F.status === 'off')).toBe(true);
  });

  it('P2 的 A/F 终点互换在 F3 生效,来源标 swap,其余站位仍是公用', () => {
    const routine = createSampleRoutine();
    const pass = routine.passes.find((p) => p.id === 'P2')!;
    const resolved = resolveFormation(routine, pass, 'F3');
    const f3 = routine.formations.find((f) => f.id === 'F3')!;
    expect(resolved.positions.A).toEqual(f3.positions.F);
    expect(resolved.positions.F).toEqual(f3.positions.A);
    expect(resolved.sources.A).toBe('swap');
    expect(resolved.sources.B).toBe('shared');
  });

  it('P2 的 C 在 S2 第 2 拍退场、第 3 拍从指定边界入场', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    const s2 = tl.frames.filter((f) => f.passId === 'P2' && f.segmentId === 'S2' && f.kind === 'move');
    expect(s2[1].dancers.C.status).toBe('exiting');
    expect(s2[2].dancers.C.status).toBe('entering');
    const left = routine.boundaries.find((b) => b.id === 'B_LEFT')!;
    expect(s2[2].dancers.C.pos).toEqual(left.pos);
    // 没有缺入口警告
    expect(tl.warnings.filter((w) => w.passId === 'P2')).toHaveLength(0);
  });

  it('P3 退场后,目标队形的保持帧里 F 仍在台下', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    const holds = tl.frames.filter((f) => f.passId === 'P3' && f.kind === 'hold');
    // F 在 S1 退场;S1 之后的所有保持帧 F 都是 off
    const f2Hold = holds.find((f) => f.formationId === 'F2');
    expect(f2Hold!.dancers.F.status).toBe('off');
    expect(f2Hold!.dancers.F.pos).toBeNull();
  });

  it('跨段串联某人路线:起点、中途站、落点都能取到', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    const route = dancerRoute(routine, tl, 'B');
    // B 在 S2 有中途站 W_B1
    const s2points = route.filter((r) => r.status === 'on' && r.pos);
    expect(s2points.length).toBeGreaterThanOrEqual(3);
  });
});

describe('方位口令', () => {
  it('舞台坐标下的八方位正确,镜像不改变文案', () => {
    expect(directionWord(v(0, 0), v(1, 0))).toBe('舞台左');
    expect(directionWord(v(0, 0), v(-1, 0))).toBe('舞台右');
    expect(directionWord(v(0, 0), v(0, 1))).toBe('台后');
    expect(directionWord(v(0, 0), v(0, -1))).toBe('台口');
    expect(directionWord(v(0, 0), v(0, 0))).toBe('不动');
  });
});

describe('撤回恢复', () => {
  it('站位和中途站在同一份历史里,撤回一起恢复', () => {
    const routine = createSampleRoutine();
    let hist = initHistory(routine);
    const withPos = setFormationPosition(routine, 'F1', 'A', v(0, 0));
    hist = historyReducer(hist, { type: 'push', updater: () => withPos });
    const withWp = addWaypoint(withPos, 'S1', {
      id: 'W_X',
      dancerId: 'A',
      atBeat: 2,
      pos: v(0.1, 0.1),
    });
    hist = historyReducer(hist, { type: 'push', updater: () => withWp });
    hist = historyReducer(hist, { type: 'undo' });
    expect(hist.present.formations.find((f) => f.id === 'F1')!.positions.A).toEqual(v(0, 0));
    expect(hist.present.segments.find((s) => s.id === 'S1')!.waypoints).toHaveLength(0);
    hist = historyReducer(hist, { type: 'undo' });
    expect(hist.present.formations.find((f) => f.id === 'F1')!.positions.A).toEqual(routine.formations[0].positions.A);
  });

  it('redo 可以重做', () => {
    const routine = createSampleRoutine();
    let hist = initHistory(routine);
    const next = removeExit(routine, 'P2', 'S2', 'C');
    hist = historyReducer(hist, { type: 'push', updater: () => next });
    hist = historyReducer(hist, { type: 'undo' });
    expect(hist.present.passes.find((p) => p.id === 'P2')!.exits).toHaveLength(1);
    hist = historyReducer(hist, { type: 'redo' });
    expect(hist.present.passes.find((p) => p.id === 'P2')!.exits).toHaveLength(0);
  });
});

describe('导出', () => {
  it('包含每人拍数、进出场、简图与来源标注', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    const text = buildExportText(routine, tl);
    expect(text).toContain('排练导出');
    expect(text).toContain('终点互换');
    expect(text).toContain('缺入口安排');
    expect(text).toContain('走位简图');
    expect(text).toContain('公用段');
  });

  it('在台拍数按真实帧统计,段末不再误标退场', () => {
    const routine = createSampleRoutine();
    const tl = buildTimeline(routine);
    const text = buildExportText(routine, tl);
    // P1 全员全程在台:每人 20/20
    const p1Section = text.split('## 第一遍')[1].split('## 第二遍')[0];
    const counts = [...p1Section.matchAll(/在台拍数:(\d+) \/ 20/g)].map((m) => Number(m[1]));
    expect(counts).toHaveLength(6);
    expect(counts.every((c) => c === 20)).toBe(true);
    // 最后一拍是正常落点,不应出现"→ 退场"
    expect(p1Section).not.toContain('→ 退场');
    // P3 的 F 在第 3 拍退场(该拍仍在台上走向边界),在台 4 保持+3 移动=7 拍;第4拍起台下
    const p3Section = text.split('## 第三遍')[1];
    const fLine = p3Section.match(/■ F\s+在台拍数:(\d+)/);
    expect(Number(fLine![1])).toBe(7);
  });
});
