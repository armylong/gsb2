import { describe, expect, it } from 'vitest';
import {
  computeNumbering,
  findDuplicatePairs,
  findSameTitleDifferentEdition,
  formatNumberList,
  isSameEdition,
  toRuns,
} from './numbering';
import { buildExport } from './export';
import { createInitialState, INITIAL_DELETED_REFS, INITIAL_REFS, INITIAL_SECTIONS } from '../data/seed';
import { docReducer } from '../state/reducer';
import type { DocState, Section } from '../types';

function baseline() {
  return computeNumbering({
    sections: INITIAL_SECTIONS,
    refs: INITIAL_REFS,
    deletedRefs: INITIAL_DELETED_REFS,
  });
}

describe('编号规则（需求1）', () => {
  it('按第一次出现顺序编号，同一条资料多处引用只占一个号', () => {
    const r = baseline();
    const byId = (id: string) => r.numberByRef.get(id);
    expect(byId('r1')).toBe(1); // s1 第1段首次出现，s1 第3段再次引用
    expect(byId('r2')).toBe(2);
    expect(byId('r5')).toBe(3);
    expect(byId('r6')).toBe(4);
    expect(byId('r3')).toBe(5);
    expect(byId('r4')).toBe(6);
    expect(byId('r7')).toBe(7);
    expect(byId('r2d')).toBe(8);
    expect(byId('r8')).toBe(9);
    // r1 在 s1 出现两次、s2 又与 r6 同组引用一次，共三处位置但只有一个编号
    const r1 = r.numbered.find((n) => n.refId === 'r1')!;
    expect(r1.occurrences).toHaveLength(3);
    expect(r.numbered).toHaveLength(9);
  });

  it('同处多引时只有连续号码合并为范围，不连续逐个列出', () => {
    expect(formatNumberList([3, 4])).toBe('3-4');
    expect(formatNumberList([1, 2, 3])).toBe('1-3');
    expect(formatNumberList([1, 4])).toBe('1,4');
    expect(formatNumberList([2, 4, 5, 6])).toBe('2,4-6');
    expect(toRuns([1, 2, 4, 5, 7]).map((r) => [r.start, r.end])).toEqual([
      [1, 2],
      [4, 5],
      [7, 7],
    ]);

    const r = baseline();
    // s2 第1段 ⟦r5,r6⟧ -> 3,4 连续
    const g1 = r.groups.get('s2-p0-g0')!;
    expect(g1.label).toBe('3-4');
    // s2 第2段 ⟦r1,r6⟧ -> 1,4 不连续
    const g2 = r.groups.get('s2-p1-g0')!;
    expect(g2.label).toBe('1,4');
    // s3 第1段 ⟦r3,r4⟧ -> 5,6
    expect(r.groups.get('s3-p0-g0')!.label).toBe('5-6');
    // s4 第2段 ⟦r2d,r2⟧ -> 号码 8 和 2，排序后不连续
    expect(r.groups.get('s4-p1-g0')!.label).toBe('2,8');
  });
});

describe('调整章节 / 隐藏 / 移动（需求2）', () => {
  it('章节重排后编号与首次出现位置随之改变', () => {
    const state = createInitialState();
    // 把第四节连续上移三次，直到排在第一节之前
    let reordered = state;
    for (let i = 0; i < 3; i += 1) {
      reordered = docReducer(reordered, { type: 'MOVE_SECTION', sectionId: 's4', direction: -1 });
    }
    const r = computeNumbering({
      sections: reordered.sections.filter((s) => !s.hidden),
      refs: reordered.refs,
      deletedRefs: reordered.deletedRefs,
      merges: reordered.merges,
    });
    // 新顺序：s4 先出现 r2d(=1)、同段带出 r2(=2)、r8(=3)（ghost 断链），随后 s1 的 r1=4 ...
    expect(r.numberByRef.get('r2d')).toBe(1);
    expect(r.numberByRef.get('r2')).toBe(2);
    expect(r.numberByRef.get('r8')).toBe(3);
    expect(r.numberByRef.get('r1')).toBe(4);
    expect(r.firstByRef.get('r2d')!.sectionId).toBe('s4');
    expect(r.firstByRef.get('r1')!.sectionId).toBe('s1');
  });

  it('隐藏某节后，该节引用退出编号，其余号码重排', () => {
    const state = createInitialState();
    const hidden = docReducer(state, { type: 'TOGGLE_HIDDEN', sectionId: 's2' });
    const r = computeNumbering({
      sections: hidden.sections.filter((s) => !s.hidden),
      refs: hidden.refs,
      deletedRefs: hidden.deletedRefs,
      merges: hidden.merges,
    });
    // r5/r6 只在 s2 被引用，隐藏后不再占号
    expect(r.numberByRef.has('r5')).toBe(false);
    expect(r.numberByRef.has('r6')).toBe(false);
    // r3 原 5 -> 现在 3（r1=1,r2=2,r3=3）
    expect(r.numberByRef.get('r3')).toBe(3);
    expect(r.numberByRef.get('r-ghost')).toBeUndefined();
    // 隐藏节的组不在结果 groups 中
    expect(r.groups.has('s2-p0-g0')).toBe(false);
  });

  it('把一条引用移到另一节后，首次出现位置与编号更新', () => {
    const state = createInitialState();
    // r8 的引用实例 id 是 s4-p3-g0-i0（s4 第4段唯一组）
    const itemId = 's4-p3-g0-i0';
    const moved = docReducer(state, {
      type: 'MOVE_CITATION',
      itemId,
      targetSectionId: 's1',
      targetParagraphId: 's1-p2',
    });
    const r = computeNumbering({
      sections: moved.sections.filter((s) => !s.hidden),
      refs: moved.refs,
      deletedRefs: moved.deletedRefs,
      merges: moved.merges,
    });
    // r8 现在首次出现在 s1 第3段（索引2）末尾
    expect(r.firstByRef.get('r8')!.sectionId).toBe('s1');
    expect(r.firstByRef.get('r8')!.paragraphId).toBe('s1-p2');
    // 遍历顺序：s1 中 r1、r2、r1、然后 r8 -> r8 成为 3；其后 r5=4 ...
    expect(r.numberByRef.get('r8')).toBe(3);
    expect(r.numberByRef.get('r5')).toBe(4);
    // 原 s4 段落里该组已被移除
    const s4 = moved.sections.find((s) => s.id === 's4')!;
    const p3 = s4.paragraphs[3];
    expect(p3.segments.some((seg) => seg.kind === 'cite')).toBe(false);
    // 目标段落末尾出现新组且保留同一 item id / refId
    const s1p2 = moved.sections.find((s) => s.id === 's1')!.paragraphs[2];
    const last = s1p2.segments[s1p2.segments.length - 1];
    expect(last.kind).toBe('cite');
    if (last.kind === 'cite') {
      expect(last.items[0].id).toBe(itemId);
      expect(last.items[0].refId).toBe('r8');
    }
  });
});

describe('同名异版与删除样例（需求3）', () => {
  it('能识别书名相同版次不同的两条资料', () => {
    const groups = findSameTitleDifferentEdition(INITIAL_REFS);
    expect(groups).toHaveLength(1);
    expect(groups[0].map((r) => r.id).sort()).toEqual(['r3', 'r4']);
    const pair = groups[0];
    expect(isSameEdition(pair[0], pair[1])).toBe(false);
  });

  it('重复书目对被识别为同一版', () => {
    const pairs = findDuplicatePairs(INITIAL_REFS);
    const ids = pairs.map(([a, b]) => [a.id, b.id].sort().join('+'));
    expect(ids).toContain('r2+r2d');
    // 同名异版不算重复
    expect(ids).not.toContain('r3+r4');
  });

  it('已删除资料的引用单独标记断链，其余号码正常', () => {
    const r = baseline();
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0].rawRefId).toBe('r-ghost');
    expect(r.missing[0].tombstone?.title).toContain('油印时代的讲义');
    // 其余 9 条资料全部正常编号
    expect(r.numbered).toHaveLength(9);
    const ghostGroup = r.groups.get('s4-p2-g0')!;
    expect(ghostGroup.items[0].missing).toBe(true);
    expect(ghostGroup.label).toBe('');
  });
});

describe('合并与撤回（需求4）', () => {
  it('合并两条同一版重复书目后引用归并、号码重排，撤回后完全还原', () => {
    let state: DocState = createInitialState();
    const before = baseline();
    expect(before.numberByRef.get('r2d')).toBe(8);
    expect(before.numberByRef.get('r8')).toBe(9);

    const affected = ['s4-p0-g0-i0', 's4-p1-g0-i0']; // r2d 的两处引用实例
    state = docReducer(state, {
      type: 'CONFIRM_MERGE',
      survivorId: 'r2',
      mergedId: 'r2d',
      affectedItemIds: affected,
    });

    // 被合并条目移出资料表，合并记录留存
    expect(state.refs.some((r) => r.id === 'r2d')).toBe(false);
    expect(state.merges).toHaveLength(1);

    const merged = computeNumbering({
      sections: state.sections.filter((s) => !s.hidden),
      refs: state.refs,
      deletedRefs: state.deletedRefs,
      merges: state.merges,
    });
    // 不再有 r2d 这个 canonical 号；r2d 的引用全部解析到 r2（2）
    expect(merged.numberByRef.has('r2d')).toBe(false);
    const gS4p0 = merged.groups.get('s4-p0-g0')!;
    expect(gS4p0.items[0].canonicalRefId).toBe('r2');
    expect(gS4p0.items[0].number).toBe(2);
    expect(gS4p0.label).toBe('2'); // 原 [8] 变成 [2]
    const gS4p1 = merged.groups.get('s4-p1-g0')!;
    expect(gS4p1.label).toBe('2'); // 原 [2,8] 两条归并后只剩一个号
    // 少一条 canonical 资料，r8 从 9 变为 8
    expect(merged.numberByRef.get('r8')).toBe(8);
    expect(merged.numbered).toHaveLength(8);

    // 撤回合并
    state = docReducer(state, { type: 'UNDO_MERGE', mergeId: state.merges[0].id });
    expect(state.refs.some((r) => r.id === 'r2d')).toBe(true);
    expect(state.merges).toHaveLength(0);

    const restored = computeNumbering({
      sections: state.sections.filter((s) => !s.hidden),
      refs: state.refs,
      deletedRefs: state.deletedRefs,
      merges: state.merges,
    });
    expect(restored.numberByRef.get('r2d')).toBe(8);
    expect(restored.numberByRef.get('r8')).toBe(9);
    expect(restored.groups.get('s4-p1-g0')!.label).toBe('2,8');
    // 每处引用实例的原始来源从未被改写
    const item = state.sections
      .flatMap((s) => s.paragraphs.flatMap((p) => p.segments))
      .find((seg) => seg.kind === 'cite' && seg.id === 's4-p1-g0');
    if (item?.kind === 'cite') {
      expect(item.items.find((i) => i.id === 's4-p1-g0-i0')?.refId).toBe('r2d');
      expect(item.items.find((i) => i.id === 's4-p1-g0-i1')?.refId).toBe('r2');
    } else {
      throw new Error('测试夹具缺失');
    }
  });

  it('恢复已删除资料后它重新获得编号且断链消失', () => {
    let state = createInitialState();
    state = docReducer(state, { type: 'RESTORE_DELETED', refId: 'r-ghost' });
    expect(state.deletedRefs).toHaveLength(0);
    const r = computeNumbering({
      sections: state.sections.filter((s) => !s.hidden),
      refs: state.refs,
      deletedRefs: state.deletedRefs,
      merges: state.merges,
    });
    expect(r.missing).toHaveLength(0);
    // ghost 在 s4 第3段首次出现，此时已有 8 条编号资料 -> ghost=9，其后 r8=10
    expect(r.numberByRef.get('r-ghost')).toBe(9);
    expect(r.numberByRef.get('r8')).toBe(10);
  });
});

describe('节选导出（需求5）', () => {
  it('只导出第三节：独立编号且主稿基线不受影响', () => {
    const state = createInitialState();
    const bundle = buildExport(state, new Set(['s3']));
    expect(bundle.selectedSections.map((s) => s.id)).toEqual(['s3']);
    // 第三节内首次出现：r3=1, r4=2, r7=3
    expect(bundle.result.numberByRef.get('r3')).toBe(1);
    expect(bundle.result.numberByRef.get('r4')).toBe(2);
    expect(bundle.result.numberByRef.get('r7')).toBe(3);
    expect(bundle.carried.map((c) => c.number)).toEqual([1, 2, 3]);
    // s3 首段 ⟦r3,r4⟧ 在导出编号下是 1-2
    expect(bundle.result.groups.get('s3-p0-g0')!.label).toBe('1-2');
    // 漏带清单：其余 6 条主稿资料
    expect(bundle.leftBehind.map((r) => r.id).sort()).toEqual(
      ['r1', 'r2', 'r2d', 'r5', 'r6', 'r8'].sort(),
    );
    expect(bundle.markdown).toContain('# 讲义节选（独立导出）');
    expect(bundle.markdown).toContain('## 参考资料');
    expect(bundle.markdown).toContain('[1] 林晚晴：《认知心理学讲义》，第2版');
    // 主稿基线仍是 9 条编号、r3=5
    expect(baseline().numberByRef.get('r3')).toBe(5);
  });

  it('导出第四节时能看出断链与漏带资料', () => {
    const state = createInitialState();
    const bundle = buildExport(state, new Set(['s4']));
    expect(bundle.missing).toHaveLength(1);
    expect(bundle.missing[0].rawRefId).toBe('r-ghost');
    // s4 引用 r2d、r2、ghost、r8 -> 可编号 3 条（r2d=1,r2=2,r8=3）
    expect(bundle.carried.map((c) => c.refId)).toEqual(['r2d', 'r2', 'r8']);
    expect(bundle.markdown).toContain('资料缺失:《油印时代的讲义');
    // s1-s3 的资料都属于漏带
    expect(bundle.leftBehind.some((r) => r.id === 'r1')).toBe(true);
    expect(bundle.leftBehind.some((r) => r.id === 'r3')).toBe(true);
  });

  it('导出全部章节时携带全部 9 条资料、无漏带', () => {
    const state = createInitialState();
    const bundle = buildExport(state, new Set(state.sections.map((s: Section) => s.id)));
    expect(bundle.carried).toHaveLength(9);
    expect(bundle.leftBehind).toHaveLength(0);
    expect(bundle.missing).toHaveLength(1);
  });

  it('RESET 后状态回到初始夹具', () => {
    let state = createInitialState();
    state = docReducer(state, { type: 'MOVE_SECTION', sectionId: 's1', direction: 1 });
    state = docReducer(state, { type: 'TOGGLE_HIDDEN', sectionId: 's2' });
    state = docReducer(state, { type: 'RESET' });
    expect(state.sections.every((s) => !s.hidden)).toBe(true);
    expect(state.sections[0].id).toBe('s1');
    expect(state.merges).toHaveLength(0);
    expect(state.refs).toHaveLength(9);
    expect(state.deletedRefs).toHaveLength(1);
  });
});
