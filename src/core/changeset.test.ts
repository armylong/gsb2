import { describe, expect, it } from 'vitest';
import type { Source } from './types';
import { applySourceEdit, previewSourceEdit } from './changeset';
import { SEED_STATE } from './seed';
import { analyzeRelations } from './graph';
import { civilToOrdinal } from './dates';
import { exportJson, exportMarkdown, ordinalLabel, parseChronicleFile } from './exporter';

function clone<T>(v: T): T {
  return structuredClone(v);
}

describe('资料编辑影响预览', () => {
  it('一份资料改两个事件的日期，预览列出原始变化与有效范围变化', () => {
    const state = clone(SEED_STATE);
    const source = clone(state.sources.find((s) => s.id === 's_diary')!);
    // 夜校在 1928 年内细化到日；入厂说法收窄到 1929 上半年
    source.citations = source.citations.map((c) => {
      if (c.eventId === 'e_night') {
        return { ...c, dating: { kind: 'exact', date: { year: 1928, month: 9, day: 12 } } };
      }
      if (c.eventId === 'e_factory') {
        return { ...c, dating: { kind: 'range', start: { year: 1929, month: 1 }, end: { year: 1929, month: 6 } } };
      }
      return c;
    });
    const preview = previewSourceEdit(state, source);
    const changedIds = preview.changes.filter((c) => c.newDating).map((c) => c.eventId);
    expect(changedIds).toContain('e_night');
    expect(changedIds).toContain('e_factory');
    expect(preview.changes.find((c) => c.eventId === 'e_night')!.rangeChanged).toBe(true);
    // 入厂新窗口（1929 上半年）比关系给出的窗口更窄，有效范围同样变化
    const factory = preview.changes.find((c) => c.eventId === 'e_factory')!;
    expect(factory.rangeChanged).toBe(true);
    expect(preview.conflict).toHaveLength(0);
  });

  it('一处日期改动经关系链牵连其他事件时，预览标出链条上的冲突', () => {
    const state = clone(SEED_STATE);
    const source = clone(state.sources.find((s) => s.id === 's_diary')!);
    // 夜校推后到 1929 年：经"夜校 早于 回信 早于 风潮"链条，
    // 风潮（1928-12 确知）的允许下界被推到 1930 年，与确知日不相容
    source.citations = source.citations.map((c) =>
      c.eventId === 'e_night'
        ? { ...c, dating: { kind: 'exact', date: { year: 1929 } } }
        : c
    );
    const preview = previewSourceEdit(state, source);
    const conflictIds = preview.conflict.map((c) => c.eventId);
    expect(
      conflictIds.some((id) => ['e_letter', 'e_strike'].includes(id))
    ).toBe(true);
  });

  it('已手工确认的事件进 locked，不会被直接覆盖', () => {
    const state = clone(SEED_STATE);
    state.events.find((e) => e.id === 'e_night')!.confirmed = true;
    const source = clone(state.sources.find((s) => s.id === 's_diary')!);
    source.citations = source.citations.map((c) =>
      c.eventId === 'e_night'
        ? { ...c, dating: { kind: 'exact', date: { year: 1927, month: 9 } } }
        : c
    );
    const preview = previewSourceEdit(state, source);
    expect(preview.locked.map((c) => c.eventId)).toContain('e_night');

    const next = applySourceEdit(state, source, new Set(preview.apply.map((c) => c.eventId)));
    const night = next.events.find((e) => e.id === 'e_night')!;
    expect(night.dating.kind).toBe('exact');
    if (night.dating.kind === 'exact') expect(night.dating.date.year).toBe(1928); // 仍是原值
    expect(night.confirmed).toBe(true);
  });

  it('与关系不相容的日期进 conflict 组并给出原因', () => {
    const state = clone(SEED_STATE);
    // 风潮在 1928-12，且关系要求 风潮 早于 入厂；把入厂说成 1925–1926 必然冲突
    const source = clone(state.sources.find((s) => s.id === 's_archive')!);
    const edited: Source = {
      ...source,
      citations: source.citations.map((c) =>
        c.eventId === 'e_factory'
          ? {
              ...c,
              quote: '另有一页称入厂在民国十四至十五年间。',
              dating: { kind: 'range', start: { year: 1925 }, end: { year: 1926 } },
            }
          : c
      ),
    };
    const preview = previewSourceEdit(state, edited);
    const conflict = preview.conflict.find((c) => c.eventId === 'e_factory');
    expect(conflict).toBeDefined();
    expect(conflict!.conflictReason).toBeTruthy();
  });

  it('只提先后、不给日期的摘录不改变事件纪年', () => {
    const state = clone(SEED_STATE);
    const source = clone(state.sources.find((s) => s.id === 's_chen')!);
    const preview = previewSourceEdit(state, source);
    expect(preview.changes.every((c) => c.newDating !== undefined || !c.rangeChanged)).toBe(true);
  });

  it('提交后事件纪年更新并自动关联新资料', () => {
    const state = clone(SEED_STATE);
    const fresh: Source = {
      id: 's_new',
      title: '补访记录',
      kind: '访谈',
      informant: '林文昭',
      text: '搬家确在民国十五年。',
      citations: [
        {
          eventId: 'e_move',
          quote: '搬家确在民国十五年。',
          dating: { kind: 'exact', date: { year: 1926 } },
        },
      ],
    };
    const preview = previewSourceEdit(state, fresh);
    // 新资料尚未被事件关联，受影响条目在 changes 组；显式接受即可
    const accepted = new Set(preview.changes.filter((c) => c.newDating).map((c) => c.eventId));
    const next = applySourceEdit(state, fresh, accepted);
    const move = next.events.find((e) => e.id === 'e_move')!;
    expect(move.sourceIds).toContain('s_new');
    expect(move.dating.kind).toBe('exact');
    if (move.dating.kind === 'exact') expect(move.dating.date.year).toBe(1926);
    expect(next.sources.find((s) => s.id === 's_new')).toBeDefined();
  });
});

describe('导出与读回', () => {
  it('JSON 往返保留原始精度（年精度不会被补成月/日）与选中事件', () => {
    const state = clone(SEED_STATE);
    state.selectedIds = ['e_move', 'e_worship'];
    const text = exportJson(state);
    const back = parseChronicleFile(text);

    const move = back.events.find((e) => e.id === 'e_move')!;
    expect(move.dating.kind).toBe('range');
    if (move.dating.kind === 'range') {
      expect(move.dating.start).toEqual({ year: 1926 }); // 没有 month/day 字段
      expect(move.dating.end).toEqual({ year: 1929 });
    }
    const night = back.events.find((e) => e.id === 'e_night')!;
    if (night.dating.kind === 'exact') {
      expect(night.dating.date.day).toBeUndefined(); // 月精度不补日
    }
    expect(back.selectedIds.sort()).toEqual(['e_move', 'e_worship']);
    expect(back.relations).toHaveLength(state.relations.length);
  });

  it('读回后关系引擎结果与导出前一致', () => {
    const before = analyzeRelations(SEED_STATE.events, SEED_STATE.relations);
    const back = parseChronicleFile(exportJson(SEED_STATE));
    const after = analyzeRelations(back.events, back.relations);
    for (const id of Object.keys(before.byId)) {
      expect(after.byId[id].derivedLow).toBe(before.byId[id].derivedLow);
      expect(after.byId[id].derivedHigh).toBe(before.byId[id].derivedHigh);
      expect(after.byId[id].inCycle).toBe(before.byId[id].inCycle);
    }
  });

  it('损坏/外来文件被拒绝', () => {
    expect(() => parseChronicleFile('{"hello":1}')).toThrow();
    expect(() => parseChronicleFile('not json')).toThrow();
  });

  it('Markdown 年表带依据、含无年份专区与循环矛盾章节', () => {
    const md = exportMarkdown(SEED_STATE);
    expect(md).toContain('口述史年表（带依据）');
    expect(md).toContain('陈秀兰');
    expect(md).toContain('资料依据');
    expect(md).toContain('年份无考事件');
    expect(md).toContain('循环矛盾');
    expect(md).toContain('码头公所开张');
    // 收紧依据应点名关系
    expect(md).toContain('范围收紧依据');
  });

  it('选中事件在 Markdown 中标注', () => {
    const state = clone(SEED_STATE);
    state.selectedIds = ['e_strike'];
    expect(exportMarkdown(state)).toContain('已选中');
  });

  it('序数日工具 sanity', () => {
    expect(ordinalLabel(civilToOrdinal(1928, 12, 3))).toBe('1928-12-03');
  });
});
