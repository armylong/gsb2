import { describe, expect, it } from 'vitest';
import type { Project, Segment } from './types';
import { buildCells, effectiveAt, resizeSegment, setSegmentDrawing, setSegmentNote, splitSegment } from './timeline';
import { rangeMove } from './rangeMove';
import { clapperWarnings } from './clappers';
import { exportFrameList } from './exportCsv';
import { createSampleProject } from './sample';

function seg(trackId: string, start: number, end: number, drawingId: string | null, id = `s_${trackId}_${start}_${end}`, note?: string): Segment {
  return { id, trackId, start, end, drawingId, note };
}

function baseProject(overrides: Partial<Project> = {}): Project {
  return {
    name: 't',
    frameCount: 20,
    fps: 12,
    lastFrame: 0,
    tracks: [
      { id: 'bg', kind: 'background', name: '背景', anchorX: 0.5, anchorY: 0.5, scale: 1 },
      { id: 'a', kind: 'puppet', name: 'A', anchorX: 0.3, anchorY: 0.7, scale: 1 },
      { id: 'b', kind: 'puppet', name: 'B', anchorX: 0.7, anchorY: 0.7, scale: 1 },
    ],
    drawings: [
      { id: 'd1', name: '画1', pose: 'idle' },
      { id: 'd2', name: '画2', pose: 'stepR' },
      { id: 'd3', name: '画3', pose: 'duck' },
    ],
    segments: [],
    clappers: [],
    ...overrides,
  };
}

describe('buildCells / effectiveAt', () => {
  it('区分换画、延用上一张、明确留空和未排', () => {
    const p = baseProject({
      segments: [
        seg('a', 0, 4, 'd1'),
        seg('a', 4, 6, null),
      ],
    });
    const cells = buildCells(p).find((row) => row[0].trackId === 'a')!;
    expect(cells[0]).toMatchObject({ kind: 'drawing', held: false, drawingId: 'd1' });
    expect(cells[1]).toMatchObject({ kind: 'drawing', held: true });
    expect(cells[3]).toMatchObject({ kind: 'drawing', held: true });
    expect(cells[4]).toMatchObject({ kind: 'empty', held: false });
    expect(cells[5]).toMatchObject({ kind: 'empty', held: true });
    expect(cells[6]).toMatchObject({ kind: 'unassigned' });

    expect(effectiveAt(p, 'a', 2)?.kind).toBe('drawing');
    expect(effectiveAt(p, 'a', 5)?.kind).toBe('empty');
    expect(effectiveAt(p, 'a', 19)?.kind).toBe('unassigned');
    expect(effectiveAt(p, 'a', 20)).toBeUndefined();
  });
});

describe('splitSegment', () => {
  it('在帧边界拆成两段，备注留在前半段，后半段继承画', () => {
    const p = baseProject({ segments: [seg('a', 0, 8, 'd1', 's1', '轻压头部')] });
    const out = splitSegment(p, 's1', 3);
    const parts = out.segments.filter((s) => s.trackId === 'a').sort((x, y) => x.start - y.start);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({ start: 0, end: 3, drawingId: 'd1', note: '轻压头部' });
    expect(parts[1]).toMatchObject({ start: 3, end: 8, drawingId: 'd1', note: undefined });
    expect(parts[0].id).toBe('s1');
    expect(parts[1].id).not.toBe('s1');
  });

  it('拆点不在段内部时原样返回', () => {
    const p = baseProject({ segments: [seg('a', 2, 6, 'd1', 's1')] });
    expect(splitSegment(p, 's1', 2)).toBe(p);
    expect(splitSegment(p, 's1', 6)).toBe(p);
    expect(splitSegment(p, 'nope', 3)).toBe(p);
  });

  it('拆开后可以只换前半段的画，后半段保持延用', () => {
    const p = baseProject({ segments: [seg('a', 0, 8, 'd1', 's1')] });
    const split = splitSegment(p, 's1', 4);
    const front = split.segments.find((s) => s.end === 4)!;
    const changed = setSegmentDrawing(split, front.id, 'd2');
    const cells = buildCells(changed).find((row) => row[0].trackId === 'a')!;
    expect(cells[3].drawingId).toBe('d2');
    expect(cells[4].drawingId).toBe('d1');
  });
});

describe('resizeSegment', () => {
  it('普通拉长顶到下一段会被夹住，不推开后面的段', () => {
    const p = baseProject({
      segments: [seg('a', 0, 4, 'd1', 's1'), seg('a', 4, 8, 'd2', 's2')],
    });
    const out = resizeSegment(p, 's1', 'right', 10, false);
    const s1 = out.segments.find((s) => s.id === 's1')!;
    const s2 = out.segments.find((s) => s.id === 's2')!;
    expect(s1.end).toBe(4);
    expect(s2.start).toBe(4);
  });

  it('后移模式拉长会把后面的段整体推开', () => {
    const p = baseProject({
      segments: [seg('a', 0, 4, 'd1', 's1'), seg('a', 4, 8, 'd2', 's2')],
    });
    const out = resizeSegment(p, 's1', 'right', 7, true);
    const s1 = out.segments.find((s) => s.id === 's1')!;
    const s2 = out.segments.find((s) => s.id === 's2')!;
    expect(s1.end).toBe(7);
    expect(s2.start).toBe(7);
    expect(s2.end).toBe(11);
    expect(out.frameCount).toBe(20);
  });

  it('后移模式拉长超出总帧数时延长草案', () => {
    const p = baseProject({
      frameCount: 10,
      segments: [seg('a', 0, 8, 'd1', 's1')],
    });
    const out = resizeSegment(p, 's1', 'right', 14, true);
    expect(out.frameCount).toBe(14);
    expect(out.segments.find((s) => s.id === 's1')!.end).toBe(14);
  });

  it('左边只允许在段内部收缩', () => {
    const p = baseProject({ segments: [seg('a', 2, 8, 'd1', 's1')] });
    const out = resizeSegment(p, 's1', 'left', 0, true);
    expect(out.segments.find((s) => s.id === 's1')!.start).toBe(3);
  });

  it('普通模式向右拉长到无人区可以直接长出去', () => {
    const p = baseProject({ segments: [seg('a', 0, 4, 'd1', 's1')] });
    const out = resizeSegment(p, 's1', 'right', 9, false);
    expect(out.segments.find((s) => s.id === 's1')!.end).toBe(9);
    // 总帧数随最长内容扩大；缩短不会反向裁掉其他轨的内容
    expect(out.frameCount).toBe(20);
  });
});

describe('备注跟画走', () => {
  it('设为明确留空时清掉备注，留空段也不能再写备注', () => {
    const p = baseProject({ segments: [seg('a', 0, 4, 'd1', 's1', '备注A')] });
    const emptied = setSegmentDrawing(p, 's1', null);
    expect(emptied.segments[0].drawingId).toBeNull();
    expect(emptied.segments[0].note).toBeUndefined();
    const noted = setSegmentNote(emptied, 's1', '不该生效');
    expect(noted.segments[0].note).toBeUndefined();
  });
});

describe('rangeMove 双轨移动', () => {
  function twoTrackProject(): Project {
    return baseProject({
      frameCount: 24,
      segments: [
        seg('a', 0, 4, 'd1', 'a1', 'A备注'),
        seg('a', 8, 12, 'd2', 'a2'),
        seg('b', 0, 4, 'd3', 'b1'),
        seg('b', 8, 12, 'd1', 'b2'),
      ],
      clappers: [{ id: 'c1', frame: 2, label: '钉住的拍板' }],
    });
  }

  it('check 模式发现目标位置被占，返回冲突且不改动', () => {
    const p = twoTrackProject();
    const res = rangeMove(p, ['a', 'b'], 0, 4, 8, 'check');
    expect(res.project).toBeNull();
    expect(res.conflicts.length).toBeGreaterThan(0);
    expect(res.conflicts.every((c) => c.frame >= 8)).toBe(true);
  });

  it('overwrite 模式用新段覆盖目标位置，旧段被裁掉', () => {
    const p = twoTrackProject();
    const res = rangeMove(p, ['a', 'b'], 0, 4, 8, 'overwrite');
    expect(res.project).not.toBeNull();
    const moved = res.project!.segments;
    const aMoved = moved.find((s) => s.trackId === 'a' && s.note === 'A备注')!;
    expect(aMoved.start).toBe(8);
    expect(aMoved.end).toBe(12);
    // 原来 8-12 的 a2 已被覆盖
    expect(moved.find((s) => s.id === 'a2')).toBeUndefined();
    // 备注跟着段一起搬
    expect(aMoved.note).toBe('A备注');
  });

  it('移动段时拍板钉在帧号上不动，只跟帧走', () => {
    const p = twoTrackProject();
    const res = rangeMove(p, ['a', 'b'], 0, 4, 4, 'overwrite');
    expect(res.project!.clappers).toEqual(p.clappers);
    expect(res.project!.clappers[0].frame).toBe(2);
  });

  it('取消（check 冲突）后项目引用不变，撤销语义由上层快照保证', () => {
    const p = twoTrackProject();
    const res = rangeMove(p, ['a', 'b'], 0, 4, 8, 'check');
    expect(res.project).toBeNull();
    expect(p.segments).toHaveLength(4);
  });

  it('跨段边界的选区会切开段，只搬走选区内的部分', () => {
    const p = baseProject({
      segments: [seg('a', 0, 10, 'd1', 'long')],
    });
    const res = rangeMove(p, ['a'], 4, 8, 6, 'overwrite');
    const out = res.project!.segments.filter((s) => s.trackId === 'a').sort((x, y) => x.start - y.start);
    // 原段留下 0-4 和 8-10，中间 4-8 搬到 10-14
    expect(out.map((s) => [s.start, s.end])).toEqual([[0, 4], [8, 10], [10, 14]]);
  });

  it('不能往左移出草案起点', () => {
    const p = baseProject({ segments: [seg('a', 2, 6, 'd1', 's1')] });
    const res = rangeMove(p, ['a'], 2, 6, -10, 'overwrite');
    const moved = res.project!.segments.find((s) => s.drawingId === 'd1')!;
    expect(moved.start).toBe(0);
    expect(moved.end).toBe(4);
  });

  it('无冲突时 check 模式直接执行', () => {
    const p = baseProject({ segments: [seg('a', 0, 4, 'd1', 's1')] });
    const res = rangeMove(p, ['a'], 0, 4, 10, 'check');
    expect(res.conflicts).toHaveLength(0);
    expect(res.project).not.toBeNull();
    expect(res.project!.segments[0].start).toBe(10);
  });
});

describe('clapperWarnings', () => {
  it('标出落进明确留空范围的拍板，未排区不算', () => {
    const p = baseProject({
      segments: [
        seg('a', 0, 10, 'd1', 'a1'),
        seg('b', 4, 8, null, 'bEmpty'),
      ],
      clappers: [
        { id: 'c1', frame: 6, label: '落进留空' },
        { id: 'c2', frame: 15, label: '未排区' },
      ],
    });
    const warnings = clapperWarnings(p);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].clapperId).toBe('c1');
    expect(warnings[0].emptyTracks).toContain('b');
    expect(warnings[0].emptyTracks).not.toContain('a');
  });

  it('帧号超出草案范围也标警告', () => {
    const p = baseProject({
      frameCount: 12,
      clappers: [{ id: 'c1', frame: 99, label: '飞了' }],
    });
    const warnings = clapperWarnings(p);
    expect(warnings[0].outOfRange).toBe(true);
  });

  it('样例草案里第 11 帧拍板落在阿棕留空段，应被标出', () => {
    const warnings = clapperWarnings(createSampleProject());
    const frames = warnings.map((w) => w.frame);
    expect(frames).toContain(11);
  });
});

describe('帧率与帧号一致性', () => {
  it('换 fps 不改变每帧用画关系，只改变时间码秒数', () => {
    const p = createSampleProject();
    const csv12 = exportFrameList(p);
    const p24 = { ...p, fps: 24 };
    const csv24 = exportFrameList(p24);

    const stripTime = (csv: string) =>
      csv
        .split('\n')
        .map((line) => line.split(',').filter((_, i) => i !== 1).join(','));
    expect(stripTime(csv12)).toEqual(stripTime(csv24));

    // 第 13 帧（索引 12）在 12fps 是 1.000 秒，24fps 是 0.500 秒
    const row12 = csv12.split('\n')[13].split(',');
    const row24 = csv24.split('\n')[13].split(',');
    expect(row12[1]).toBe('1.000');
    expect(row24[1]).toBe('0.500');
  });

  it('导出清单包含延用/留空状态和拍板、备注', () => {
    const csv = exportFrameList(createSampleProject());
    expect(csv).toContain('延用上一张');
    expect(csv).toContain('明确留空');
    expect(csv).toContain('道具入画');
    expect(csv).toContain('保持微笑');
  });
});
