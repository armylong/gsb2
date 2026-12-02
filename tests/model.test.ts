import { describe, expect, it } from 'vitest';
import {
  analyze,
  applyPastePlan,
  batchContiguity,
  effectiveRow,
  nextEditableColumn,
  nextEditableSelection,
  planPaste,
  visibleRows,
  moveSelection,
  jumpGroup,
  validateEditableValue,
  pageOfIndex,
  clampPage,
} from '../src/model';
import { createState, reducer, parseDraft, toDraft, type AppState } from '../src/store';
import type { Selection } from '../src/types';
import { getTemplate } from '../src/data/templates';
import { buildExport, verifyExport } from '../src/export';

const TEMPLATE = 'T-2603';

function fresh(): AppState {
  return createState(TEMPLATE);
}

function selectLine(state: AppState, lineNo: number, column: Selection['column'] = 'paper'): AppState {
  const row = state.sheet.rows.find((item) => item.lineNo === lineNo);
  if (!row) throw new Error(`no row ${lineNo}`);
  return reducer(state, { type: 'set-selection', selection: { rowId: row.id, column } });
}

describe('成组键盘录入', () => {
  it('Tab 在可录入列之间循环并跨行跨批次', () => {
    const template = getTemplate(TEMPLATE);
    const state = fresh();
    let selection: Selection = { rowId: state.sheet.rows[0].id, column: 'remark' };
    selection = nextEditableSelection(state.sheet, template, selection, 1)!;
    expect(selection.rowId).toBe(state.sheet.rows[1].id);
    expect(selection.column).toBe('paper');

    // 跨批次：第 8 行是 2603-A 最后一行
    const lastOfA = state.sheet.rows[7];
    expect(lastOfA.batchId).toBe('B-A');
    const next = nextEditableSelection(
      state.sheet,
      template,
      { rowId: lastOfA.id, column: 'remark' },
      1,
    )!;
    expect(next.rowId).toBe(state.sheet.rows[8].id);
    expect(next.column).toBe('paper');
  });

  it('Shift+Tab 从首列回到上一行末列', () => {
    const template = getTemplate(TEMPLATE);
    const state = fresh();
    const second = state.sheet.rows[1];
    const target = nextEditableSelection(
      state.sheet,
      template,
      { rowId: second.id, column: 'paper' },
      -1,
    )!;
    expect(target.rowId).toBe(state.sheet.rows[0].id);
    expect(target.column).toBe('remark');
  });

  it('只读列被跳过，nextEditableColumn 只在录入列里走', () => {
    expect(nextEditableColumn('lineNo', 1)).toBe('paper');
    expect(nextEditableColumn('qty', 1)).toBe('remark');
    expect(nextEditableColumn('qty', -1)).toBe('color');
  });

  it('翻页后选中行跟随，页码锁定在行所在页', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    state = reducer(state, { type: 'go-page', page: 3 });
    const selection = state.sheet.selection!;
    const rows = visibleRows(state.sheet, template);
    const index = rows.findIndex((row) => row.id === selection.rowId);
    expect(pageOfIndex(index, state.sheet.pageSize)).toBe(3);
    // 翻页使选中落在该页首行
    expect(index).toBe((3 - 1) * state.sheet.pageSize);
  });

  it('排序改变后选中的主键仍是同一行', () => {
    const template = getTemplate(TEMPLATE);
    let state = selectLine(fresh(), 10, 'qty');
    const before = state.sheet.selection!.rowId;
    state = reducer(state, { type: 'set-sort', sort: 'qtyDesc' });
    expect(state.sheet.selection!.rowId).toBe(before);
    const rows = visibleRows(state.sheet, template);
    const index = rows.findIndex((row) => row.id === before);
    expect(pageOfIndex(index, state.sheet.pageSize)).toBe(state.sheet.page);
  });

  it('[ ] 在分组间跳转', () => {
    const template = getTemplate(TEMPLATE);
    const state = fresh();
    const first = state.sheet.selection!;
    const next = jumpGroup(state.sheet, template, first, 1);
    expect(next.rowId).toBe(state.sheet.rows[8].id);
    const back = jumpGroup(state.sheet, template, next, -1);
    expect(back.rowId).toBe(first.rowId);
  });

  it('clampPage 约束页码范围', () => {
    expect(clampPage(99, 48, 12)).toBe(4);
    expect(clampPage(0, 48, 12)).toBe(1);
    expect(clampPage(1, 0, 12)).toBe(1);
  });

  it('moveSelection 上下移动不越过首尾', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    const first = state.sheet.selection!;
    const up = moveSelection(state.sheet, template, 'up')!;
    expect(up.rowId).toBe(first.rowId);
    state = reducer(state, { type: 'go-page', page: 99 });
    const lastPageFirst = state.sheet.selection!;
    const down = moveSelection(state.sheet, template, 'down')!;
    expect(down.rowId).not.toBe(lastPageFirst.rowId);
    state = reducer(state, {
      type: 'set-selection',
      selection: { rowId: state.sheet.rows[state.sheet.rows.length - 1].id, column: 'paper' },
    });
    const end = state.sheet.selection!;
    const stillEnd = moveSelection(state.sheet, template, 'down')!;
    expect(stillEnd.rowId).toBe(end.rowId);
  });
});

describe('批次错行识别', () => {
  it('内置模板批次连续，无错行', () => {
    const template = getTemplate(TEMPLATE);
    const result = batchContiguity(template.rows);
    expect(result.fragmented.size).toBe(0);
    expect(result.misplacedRows.size).toBe(0);
  });

  it('把 A 批次一行挪到 C 批次后会标出错行', () => {
    const template = getTemplate(TEMPLATE);
    const rows = template.rows.map((row) => ({ ...row }));
    const moved = rows[2];
    rows[2] = { ...rows[20] };
    rows[20] = moved;
    // 重排行号以模拟单据被重排
    const relabeled = rows.map((row, index) => ({ ...row, lineNo: index + 1 }));
    const result = batchContiguity(relabeled);
    expect(result.fragmented.has('B-A')).toBe(true);
    expect(result.runCount.get('B-A')).toBeGreaterThan(1);
    expect(result.misplacedRows.size).toBeGreaterThan(0);
  });
});

describe('单元格校验', () => {
  it('数量必须是整数', () => {
    expect(validateEditableValue('qty', '120')).toEqual({ ok: true, value: 120 });
    expect(validateEditableValue('qty', '-5')).toEqual({ ok: true, value: -5 });
    expect(validateEditableValue('qty', '1.5').ok).toBe(false);
    expect(validateEditableValue('qty', 'abc').ok).toBe(false);
    expect(validateEditableValue('qty', '').ok).toBe(false);
  });

  it('纸张必须在可选值里', () => {
    expect(validateEditableValue('paper', '铜版纸 128g').ok).toBe(true);
    expect(validateEditableValue('paper', '随便纸').ok).toBe(false);
  });

  it('备注可以清空，但超长拒绝', () => {
    expect(validateEditableValue('remark', '')).toEqual({ ok: true, value: '' });
    expect(validateEditableValue('remark', 'x'.repeat(81)).ok).toBe(false);
  });
});

describe('粘贴预览', () => {
  const template = getTemplate(TEMPLATE);

  it('表头识别并按列落位，非法行单独标出', () => {
    const state = fresh();
    const anchor = { rowId: state.sheet.rows[0].id, column: 'paper' as const };
    const text = [
      '纸张\t规格\t色数\t数量\t备注',
      '胶版纸 80g\t787×1092\t单黑\t6000\t首行',
      '铜版纸 128g\t700×1000\t四色\tabc\t坏行',
    ].join('\n');
    const plan = planPaste(state.sheet, template, text, anchor);
    expect(plan.parsedRowCount).toBe(2);
    expect(plan.validCount).toBe(1);
    expect(plan.invalidCount).toBe(1);
    expect(plan.rows[0].targetLineNo).toBe(1);
    expect(plan.rows[1].targetLineNo).toBe(2);
    expect(plan.rows[1].status).toBe('invalid');
    // 有有效行即可应用（只写有效行）；不匹配行留待返回修正。
    expect(plan.ok).toBe(true);
    expect(plan.invalidCount).toBe(1);
  });

  it('有效行可应用，确认前原值不变', () => {
    const state = fresh();
    const anchor = { rowId: state.sheet.rows[0].id, column: 'paper' as const };
    const text = ['纸张\t数量', '胶版纸 80g\t6000'].join('\n');
    const plan = planPaste(state.sheet, template, text, anchor);
    expect(plan.ok).toBe(true);
    // 原状态未动
    expect(state.sheet.rows[0].paper).toBe('铜版纸 128g');
    const result = applyPastePlan(state.sheet, plan);
    expect(result.state.rows[0].paper).toBe('胶版纸 80g');
    expect(result.state.rows[0].qty).toBe(6000);
    expect(result.appliedRows).toBe(1);
  });

  it('只读列不一致的行进入不匹配', () => {
    const state = fresh();
    const anchor = { rowId: state.sheet.rows[0].id, column: 'paper' as const };
    const text = ['批次\t纸张', '9999-Z\t胶版纸 80g'].join('\n');
    const plan = planPaste(state.sheet, template, text, anchor);
    expect(plan.invalidCount).toBe(1);
    expect(plan.rows[0].reasons.join()).toContain('批次');
  });

  it('无表头粘贴按锚点列顺序落列', () => {
    const state = fresh();
    const anchor = { rowId: state.sheet.rows[0].id, column: 'qty' as const };
    const plan = planPaste(state.sheet, template, '777\t锚点备注', anchor);
    expect(plan.rows[0].cells[0].column).toBe('qty');
    expect(plan.rows[0].cells[1].column).toBe('remark');
    expect(plan.rows[0].cells[0].after).toBe('777');
  });

  it('跨页粘贴会给出各自页码；超出整张视图的行标为无效', () => {
    const state = fresh();
    const rows = visibleRows(state.sheet, template);
    const anchor = { rowId: rows[state.sheet.pageSize - 1].id, column: 'paper' as const };
    const crossing = planPaste(state.sheet, template, '胶版纸 80g\n铜版纸 128g', anchor);
    expect(crossing.validCount).toBe(2);
    expect(crossing.rows[0].page).toBe(1);
    expect(crossing.rows[1].page).toBe(2);

    const lastAnchor = { rowId: rows[rows.length - 1].id, column: 'paper' as const };
    const plan = planPaste(state.sheet, template, '胶版纸 80g\n铜版纸 128g', lastAnchor);
    expect(plan.validCount).toBe(1);
    expect(plan.invalidCount).toBe(1);
    expect(plan.rows[1].reasons[0]).toContain('可见行');
  });

  it('筛选后粘贴只落在筛选结果上', () => {
    let state = fresh();
    state = reducer(state, { type: 'set-filter', patch: { batchId: 'B-E' } });
    const rows = visibleRows(state.sheet, template);
    const anchor = { rowId: rows[0].id, column: 'paper' as const };
    const plan = planPaste(state.sheet, template, '新闻纸 45g\n哑粉纸 157g', anchor);
    expect(plan.rows[0].batchCode).toBe('2603-E');
    expect(plan.rows[1].batchCode).toBe('2603-E');
  });
});

describe('更正与合计', () => {
  it('批次更正覆盖字段，且后登记覆盖先登记', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    state = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-C', source: '第一次', qtyDelta: -100, overrides: { paper: '新闻纸 45g' } },
    });
    state = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-C', source: '第二次', qtyDelta: 0, overrides: { paper: '胶版纸 80g' } },
    });
    const row = state.sheet.rows.find((item) => item.batchId === 'B-C')!;
    const effective = effectiveRow(row, state.sheet.corrections);
    expect(effective.paper).toBe('胶版纸 80g');
    const analysis = analyze(state.sheet, template);
    const summary = analysis.summaryByBatch.get('B-C')!;
    expect(summary.baseQty).toBe(
      state.sheet.rows.filter((item) => item.batchId === 'B-C').reduce((sum, item) => sum + item.qty, 0),
    );
    expect(summary.deltaQty).toBe(-100);
    expect(summary.netQty).toBe(summary.baseQty - 100);
  });

  it('负数差额给出对应来源与当前输入', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    const base = template.rows
      .filter((row) => row.batchId === 'B-F')
      .reduce((sum, row) => sum + row.qty, 0);
    state = reducer(state, {
      type: 'add-correction',
      input: {
        batchId: 'B-F',
        source: '补退单 BT-9',
        qtyDelta: -(base + 500),
        overrides: {},
      },
    });
    const analysis = analyze(state.sheet, template);
    expect(analysis.negatives.length).toBeGreaterThan(0);
    const issue = analysis.negatives.find((item) => item.batchId === 'B-F')!;
    expect(issue.source).toContain('补退单 BT-9');
    expect(issue.input).toContain(String(-(base + 500)));
    expect(issue.value).toBe(-500);
    expect(issue.message).toContain('负数');
  });

  it('重复来源被拒绝', () => {
    let state = fresh();
    state = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-B', source: '同一来源', qtyDelta: 10, overrides: {} },
    });
    const next = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-B', source: '同一来源', qtyDelta: 10, overrides: {} },
    });
    expect(next.sheet.corrections.length).toBe(1);
    expect(next.banner?.kind).toBe('warn');
  });

  it('跨批次批量更正可一次撤销', () => {
    let state = fresh();
    const before = state.sheet.rows.reduce((sum, row) => sum + row.qty, 0);
    state = reducer(state, {
      type: 'add-corrections',
      inputs: [
        { batchId: 'B-B', source: '批量一', qtyDelta: -1500, overrides: {} },
        { batchId: 'B-E', source: '批量二', qtyDelta: 2000, overrides: { paper: '铜版纸 128g' } },
      ],
    });
    expect(state.sheet.corrections.length).toBe(2);
    const template = getTemplate(TEMPLATE);
    expect(analyze(state.sheet, template).grandDelta).toBe(500);
    state = reducer(state, { type: 'undo' });
    expect(state.sheet.corrections.length).toBe(0);
    expect(analyze(state.sheet, template).grandBase).toBe(before);
    expect(analyze(state.sheet, template).grandNet).toBe(before);
  });
});

describe('排序筛选后修改仍指向同一批次', () => {
  it('按数量降序后编辑第 3 行，批次归属不变', () => {
    const template = getTemplate(TEMPLATE);
    let state = selectLine(fresh(), 3, 'qty');
    const rowId = state.sheet.selection!.rowId;
    const originalBatch = state.sheet.rows.find((row) => row.id === rowId)!.batchId;
    state = reducer(state, { type: 'set-sort', sort: 'qtyDesc' });
    expect(state.sheet.selection!.rowId).toBe(rowId);
    state = reducer(state, { type: 'edit-cell', rowId, column: 'qty', raw: '99999' });
    const row = state.sheet.rows.find((item) => item.id === rowId)!;
    expect(row.batchId).toBe(originalBatch);
    expect(row.qty).toBe(99999);
    expect(analyze(state.sheet, template).summaryByBatch.get(originalBatch)!.baseQty).toBe(
      template.rows
        .filter((item) => item.batchId === originalBatch)
        .reduce((sum, item) => sum + (item.id === rowId ? 99999 : item.qty), 0),
    );
  });

  it('筛选视图里粘贴/编辑后清除筛选，数据仍在原批次', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    state = reducer(state, { type: 'set-filter', patch: { text: '药盒' } });
    const rows = visibleRows(state.sheet, template);
    expect(rows.every((row) => row.batchId === 'B-E')).toBe(true);
    const target = rows[0];
    state = reducer(state, { type: 'edit-cell', rowId: target.id, column: 'qty', raw: '1' });
    state = reducer(state, { type: 'set-filter', patch: { text: '' } });
    const after = state.sheet.rows.find((row) => row.id === target.id)!;
    expect(after.batchId).toBe('B-E');
    expect(after.qty).toBe(1);
  });
});

describe('撤销还原计算与视图', () => {
  it('粘贴后可整体撤销，行数据与页码一起还原', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    state = reducer(state, { type: 'locate-line', lineNo: 25 });
    state = reducer(state, { type: 'set-sort', sort: 'batch' });
    const lineNo = 25;
    const row = state.sheet.rows.find((item) => item.id === state.sheet.selection!.rowId)!;
    expect(row.lineNo).toBe(lineNo);
    const pageBefore = state.sheet.page;
    const plan = planPaste(
      state.sheet,
      template,
      ['纸张\t数量', '新闻纸 45g\t123456', '新闻纸 45g\t123457'].join('\n'),
      state.sheet.selection!,
    );
    expect(plan.ok).toBe(true);
    state = reducer(state, { type: 'apply-paste', plan });
    const touched = state.sheet.rows.find((item) => item.lineNo === lineNo)!;
    expect(touched.paper).toBe('新闻纸 45g');
    state = reducer(state, { type: 'undo' });
    const restored = state.sheet.rows.find((item) => item.lineNo === lineNo)!;
    expect(restored.paper).toBe(template.rows.find((item) => item.lineNo === lineNo)!.paper);
    expect(state.sheet.sort).toBe('batch');
    expect(state.sheet.page).toBe(pageBefore);
    expect(state.sheet.selection!.rowId).toBe(row.id);
  });

  it('撤销可恢复被删的更正与合计', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    state = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-D', source: '撤销测试', qtyDelta: -50, overrides: { spec: '880×1230' } },
    });
    const netAfter = analyze(state.sheet, template).grandNet;
    const correctionId = state.sheet.corrections[0].id;
    state = reducer(state, { type: 'remove-correction', id: correctionId });
    expect(state.sheet.corrections.length).toBe(0);
    state = reducer(state, { type: 'undo' });
    expect(state.sheet.corrections.length).toBe(1);
    expect(analyze(state.sheet, template).grandNet).toBe(netAfter);
  });

  it('重做回到撤销前的状态', () => {
    let state = fresh();
    state = reducer(state, { type: 'edit-cell', rowId: state.sheet.rows[0].id, column: 'qty', raw: '42' });
    const afterEdit = state.sheet.rows[0].qty;
    state = reducer(state, { type: 'undo' });
    state = reducer(state, { type: 'redo' });
    expect(state.sheet.rows[0].qty).toBe(afterEdit);
  });
});

describe('草稿', () => {
  it('保存并解析草稿，保留更正与视图', () => {
    let state = fresh();
    state = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-A', source: '草稿来源', qtyDelta: -10, overrides: { remark: '草稿备注' } },
    });
    state = reducer(state, { type: 'set-filter', patch: { batchId: 'B-A' } });
    state = reducer(state, { type: 'set-sort', sort: 'qtyAsc' });
    const draft = toDraft(state);
    const parsed = parseDraft(JSON.stringify(draft));
    expect(parsed).not.toBeNull();
    expect(parsed!.corrections.length).toBe(1);
    expect(parsed!.sort).toBe('qtyAsc');
    expect(parsed!.filter.batchId).toBe('B-A');
    const restored = reducer(createState(TEMPLATE), { type: 'restore-draft', draft: parsed! });
    expect(restored.sheet.sort).toBe('qtyAsc');
    expect(restored.sheet.filter.batchId).toBe('B-A');
    expect(restored.banner?.kind).toBe('draft');
  });

  it('损坏或版本不符的草稿被拒绝', () => {
    expect(parseDraft('not json')).toBeNull();
    expect(parseDraft(JSON.stringify({ version: 99 }))).toBeNull();
    expect(parseDraft(null)).toBeNull();
  });
});

describe('导出与复核', () => {
  it('导出文本可独立重算合计', () => {
    let state = fresh();
    state = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-C', source: '复核来源', qtyDelta: -2000, overrides: { color: '五色' } },
    });
    const text = buildExport(state.sheet, state.template, new Date().toISOString());
    const verification = verifyExport(text, state.sheet, state.template);
    expect(verification.fatal).toBeNull();
    expect(verification.ok).toBe(true);
    expect(verification.checks.some((check) => check.label.includes('清单总计'))).toBe(true);
    // 清单里能看到更正和总计
    expect(text).toContain('复核来源');
    expect(text).toContain('[合计]');
  });

  it('导出后篡改合计会被复核发现', () => {
    const state = fresh();
    const text = buildExport(state.sheet, state.template, new Date().toISOString());
    const tampered = text.replace(/^总计,(.*)$/m, (_match, rest: string) => {
      const cells = rest.split(',');
      cells[cells.length - 1] = '999999';
      return `总计,${cells.join(',')}`;
    });
    expect(tampered).not.toBe(text);
    const verification = verifyExport(tampered, state.sheet, state.template);
    expect(verification.ok).toBe(false);
  });
});

describe('模板', () => {
  it('内置模板行数、行号与批次连续', () => {
    const template = getTemplate(TEMPLATE);
    expect(template.rows.length).toBeGreaterThanOrEqual(48);
    template.rows.forEach((row, index) => expect(row.lineNo).toBe(index + 1));
    const contiguity = batchContiguity(template.rows);
    expect(contiguity.fragmented.size).toBe(0);
    const ids = new Set(template.rows.map((row) => row.id));
    expect(ids.size).toBe(template.rows.length);
  });

  it('短单模板可用', () => {
    const state = createState('T-SHORT');
    expect(state.sheet.rows.length).toBe(4);
  });
});

describe('更正覆盖与粘贴的交互', () => {
  it('被更正覆盖的字段粘贴时跳过并提示', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    state = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-A', source: '换纸通知', qtyDelta: 0, overrides: { paper: '新闻纸 45g' } },
    });
    const anchor = { rowId: state.sheet.rows[0].id, column: 'paper' as const };
    const plan = planPaste(state.sheet, template, '纸张\t数量\n胶版纸 80g\t100', anchor);
    const paperCell = plan.rows[0].cells.find((cell) => cell.column === 'paper')!;
    expect(paperCell.status).toBe('ignored');
    expect(paperCell.reason).toContain('换纸通知');
    expect(plan.warnings.join()).toContain('跳过该格');
  });

  it('更正后的字段显示值覆盖原值', () => {
    const template = getTemplate(TEMPLATE);
    let state = fresh();
    state = reducer(state, {
      type: 'add-correction',
      input: { batchId: 'B-B', source: '规格更正', qtyDelta: 0, overrides: { spec: '880×1230' } },
    });
    const analysis = analyze(state.sheet, template);
    const rows = state.sheet.rows.filter((row) => row.batchId === 'B-B');
    expect(rows.every((row) => analysis.effectiveById.get(row.id)!.spec === '880×1230')).toBe(true);
  });
});

describe('视图操作也进历史', () => {
  it('排序、筛选可撤销回原视图', () => {
    let state = fresh();
    const originalPage = state.sheet.page;
    state = reducer(state, { type: 'set-sort', sort: 'qtyDesc' });
    state = reducer(state, { type: 'set-filter', patch: { batchId: 'B-C' } });
    expect(state.past.length).toBe(2);
    state = reducer(state, { type: 'undo' });
    expect(state.sheet.filter.batchId).toBe('all');
    expect(state.sheet.sort).toBe('qtyDesc');
    state = reducer(state, { type: 'undo' });
    expect(state.sheet.sort).toBe('sheet');
    expect(state.sheet.page).toBe(originalPage);
  });
});
