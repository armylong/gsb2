import { describe, expect, it } from 'vitest';
import { applyStep, createExecution, rollbackExecution } from './exec';
import {
  buildPlan,
  checkPlanStale,
  computePreview,
  formatNumber,
  sortFiles,
} from './rename';
import { getScenario, makeExternalChange } from './scenarios';
import type { FakeFile, RenamePlan } from './types';

function orderedSelected(scenarioId: string) {
  const s = getScenario(scenarioId);
  const ordered = sortFiles(s.files, s.sortKey);
  return { s, orderedSelected: ordered.filter((f) => s.selectedIds.includes(f.id)) };
}

function previewFor(scenarioId: string, overrides?: Record<string, string>, caseMode?: 'sensitive' | 'insensitive') {
  const { s, orderedSelected: os } = orderedSelected(scenarioId);
  return computePreview({
    files: s.files,
    orderedSelected: os,
    rules: s.rules,
    overrides: overrides ?? s.overrides,
    caseMode: caseMode ?? s.caseMode,
    keepExtension: true,
  });
}

/** 把整个计划从头执行完（不注入失败），返回最终文件与执行状态 */
function runPlanToEnd(plan: RenamePlan, files: FakeFile[], failureStepNo: number | null = null) {
  let exec = createExecution(plan, failureStepNo);
  let current = files.map((f) => ({ ...f }));
  for (let no = 1; no <= plan.steps.length; no += 1) {
    const out = applyStep(current, exec, no);
    current = out.files;
    exec = out.exec;
    if (!out.ok) break;
  }
  return { current, exec };
}

describe('规则管线', () => {
  it('编号按顺序补零，扩展名保持原样', () => {
    expect(formatNumber(1, 1, 0, 2)).toBe('01');
    expect(formatNumber(10, 1, 2, 2)).toBe('12');
    const p = computePreview({
      files: [
        { id: 'a', name: 'IMG_x.png', sizeKb: 1, mtime: '', kind: 'png' },
        { id: 'b', name: 'IMG_y.jpg', sizeKb: 1, mtime: '', kind: 'jpg' },
      ],
      orderedSelected: [
        { id: 'a', name: 'IMG_x.png', sizeKb: 1, mtime: '', kind: 'png' },
        { id: 'b', name: 'IMG_y.jpg', sizeKb: 1, mtime: '', kind: 'jpg' },
      ],
      rules: [
        { id: 'r1', kind: 'stripPrefix', enabled: true, text: 'IMG_' },
        { id: 'r2', kind: 'number', enabled: true, placement: 'suffix', start: 1, step: 1, pad: 2, separator: '_' },
      ],
      overrides: {},
      caseMode: 'insensitive',
      keepExtension: true,
    });
    expect(p.rows[0].ruleName).toBe('x_01.png');
    expect(p.rows[1].ruleName).toBe('y_02.jpg');
  });

  it('规则顺序可调：链式替换中后一条规则能否吃到前一条的产物取决于顺序', () => {
    const baseFiles: FakeFile[] = [{ id: 'a', name: 'a.png', sizeKb: 1, mtime: '', kind: 'png' }];
    const ab = { id: 'r-ab', kind: 'replace' as const, enabled: true, find: 'a', replacement: 'b', caseSensitive: true };
    const bc = { id: 'r-bc', kind: 'replace' as const, enabled: true, find: 'b', replacement: 'c', caseSensitive: true };
    // 先 a→b 再 b→c：最终 c
    const p1 = computePreview({ files: baseFiles, orderedSelected: baseFiles, rules: [ab, bc], overrides: {}, caseMode: 'sensitive', keepExtension: true });
    // 先 b→c（无匹配）再 a→b：最终 b
    const p2 = computePreview({ files: baseFiles, orderedSelected: baseFiles, rules: [bc, ab], overrides: {}, caseMode: 'sensitive', keepExtension: true });
    expect(p1.rows[0].ruleName).toBe('c.png');
    expect(p2.rows[0].ruleName).toBe('b.png');
  });
});

describe('示例 A：两项对调', () => {
  it('识别为 swap 循环且无错误，清单用 3 步中转完成对调', () => {
    const p = previewFor('swap-pair');
    expect(p.hasError).toBe(false);
    expect(p.cycles).toHaveLength(1);
    expect(p.cycles[0].kind).toBe('swap');
    const { s, orderedSelected: os } = orderedSelected('swap-pair');
    const plan = buildPlan({
      scenarioId: s.id,
      caseMode: s.caseMode,
      keepExtension: true,
      files: s.files,
      preview: p,
      rules: s.rules,
      overrides: s.overrides,
      orderIds: os.map((f) => f.id),
    });
    expect(plan.steps.map((st) => st.kind)).toEqual(['stage-temp', 'direct-rename', 'finish-temp']);
    expect(plan.steps[0].fileId).toBe('s1-a');

    const { current, exec } = runPlanToEnd(plan, s.files);
    expect(exec.status).toBe('completed');
    const byId = new Map(current.map((f) => [f.id, f.name]));
    expect(byId.get('s1-a')).toBe('IMG_02.png');
    expect(byId.get('s1-b')).toBe('IMG_01.png');
    expect(byId.get('s1-c')).toBe('IMG_03.png');
    // 没有临时名残留
    expect(current.some((f) => f.name.includes('~tmp-rn-'))).toBe(false);
  });

  it('对调计划执行后回滚，id↔原名全部核对一致，再次执行无残留', () => {
    const s = getScenario('swap-pair');
    const p = previewFor('swap-pair');
    const plan = buildPlan({ scenarioId: s.id, caseMode: s.caseMode, keepExtension: true, files: s.files, preview: p, rules: s.rules, overrides: s.overrides, orderIds: s.selectedIds });
    const first = runPlanToEnd(plan, s.files);
    const rb = rollbackExecution(first.current, first.exec, plan, s.files);
    expect(rb.report.ok).toBe(true);
    expect(rb.report.originOk).toBe(true);
    expect(rb.report.tempClean).toBe(true);
    const byId = new Map(rb.files.map((f) => [f.id, f.name]));
    expect(byId.get('s1-a')).toBe('IMG_01.png');
    expect(byId.get('s1-b')).toBe('IMG_02.png');

    // 再试一轮完整执行
    const second = runPlanToEnd(plan, rb.files);
    expect(second.exec.status).toBe('completed');
    expect(second.current.some((f) => f.name.includes('~tmp-rn-'))).toBe(false);
  });
});

describe('示例 B：三项互占 + 指定步骤失败 + 回滚', () => {
  it('生成 4 步清单，第 2 步注入失败时只动过第 1 步的文件，回滚后完全还原', () => {
    const s = getScenario('three-cycle-fail');
    const p = previewFor('three-cycle-fail');
    expect(p.hasError).toBe(false);
    expect(p.cycles[0].kind).toBe('multi');
    expect(p.cycles[0].length).toBe(3);
    const plan = buildPlan({ scenarioId: s.id, caseMode: s.caseMode, keepExtension: true, files: s.files, preview: p, rules: s.rules, overrides: s.overrides, orderIds: s.selectedIds });
    expect(plan.steps).toHaveLength(4);
    // 顺序：中转 a → c 直接改 → b 直接改 → a 归位
    expect(plan.steps.map((st) => `${st.kind}:${st.fileId}`)).toEqual([
      'stage-temp:s2-a',
      'direct-rename:s2-c',
      'direct-rename:s2-b',
      'finish-temp:s2-a',
    ]);

    // 在第 2 步失败
    const failed = runPlanToEnd(plan, s.files, 2);
    expect(failed.exec.status).toBe('failed');
    expect(failed.exec.failedAtStepNo).toBe(2);
    expect(failed.exec.applied.map((op) => op.stepNo)).toEqual([1]);
    const moved = new Set(failed.exec.applied.map((op) => op.fileId));
    expect(moved.has('s2-a')).toBe(true);
    expect(moved.has('s2-c')).toBe(false);
    const byId = new Map(failed.current.map((f) => [f.id, f.name]));
    expect(byId.get('s2-a')).toContain('~tmp-rn-'); // a 已被中转
    expect(byId.get('s2-c')).toBe('page_C.png'); // 失败步未生效

    const rb = rollbackExecution(failed.current, failed.exec, plan, s.files);
    expect(rb.report.ok).toBe(true);
    expect(rb.report.baselineOk).toBe(true);
    expect(rb.report.originOk).toBe(true);
    expect(rb.report.tempResidue).toEqual([]);
    const restored = new Map(rb.files.map((f) => [f.id, f.name]));
    expect(restored.get('s2-a')).toBe('page_A.png');
    expect(restored.get('s2-b')).toBe('page_B.png');
    expect(restored.get('s2-c')).toBe('page_C.png');

    // 清掉失败注入后重试，成功且最终三循环正确落位
    const retry = runPlanToEnd(plan, rb.files, null);
    expect(retry.exec.status).toBe('completed');
    const finalMap = new Map(retry.current.map((f) => [f.id, f.name]));
    expect(finalMap.get('s2-a')).toBe('page_B.png');
    expect(finalMap.get('s2-b')).toBe('page_C.png');
    expect(finalMap.get('s2-c')).toBe('page_A.png');
    expect(retry.current.some((f) => f.name.includes('~tmp-rn-'))).toBe(false);
  });
});

describe('冲突分类与大小写规则切换', () => {
  it('示例 C 默认不区分大小写：报抢名、撞未选、大小写变化、目录变体', () => {
    const p = previewFor('case-collision', undefined, 'insensitive');
    const codes = p.issues.map((i) => i.code);
    expect(p.hasError).toBe(true);
    expect(codes).toContain('duplicate-target');
    expect(codes).toContain('collision-stationary');
    expect(codes).toContain('case-only-change');
    expect(codes).toContain('case-variant-in-dir');
    const dup = p.groups['duplicate-target'][0];
    expect(dup.relatedIds?.sort()).toEqual(['s3-c2', 's3-c3']);
    const collision = p.groups['collision-stationary'][0];
    expect(collision.relatedIds).toContain('s3-c4');
    const caseIssue = p.groups['case-only-change'][0];
    expect(caseIssue.level).toBe('warn');
    // 不区分大小写时 c1 形成自循环，计划需要中转
    expect(p.cycles.some((c) => c.kind === 'case-self' && c.ids.includes('s3-c1'))).toBe(true);
  });

  it('切到区分大小写：仅大小写变化变为 info 且无自循环，目录变体不再告警', () => {
    const p = previewFor('case-collision', undefined, 'sensitive');
    const caseIssue = p.groups['case-only-change']?.[0];
    expect(caseIssue?.level).toBe('info');
    expect(p.groups['case-variant-in-dir']).toBeUndefined();
    expect(p.cycles.some((c) => c.kind === 'case-self')).toBe(false);
    // 抢名与撞未选仍然是错误（精确名也相同）
    expect(p.hasError).toBe(true);
  });

  it('两项目标完全相同是硬错误，buildPlan 不应被 UI 调用；这里直接验证预览拦截', () => {
    const s = getScenario('swap-pair');
    const p = computePreview({
      files: s.files,
      orderedSelected: s.files.slice(0, 2),
      rules: [],
      overrides: { 's1-a': 'same.png', 's1-b': 'same.png' },
      caseMode: 'sensitive',
      keepExtension: true,
    });
    expect(p.hasError).toBe(true);
    expect(p.groups['duplicate-target']).toHaveLength(1);
  });
});

describe('计划陈旧检查', () => {
  it('预览后外部新增占据最后一步目标名 → 预检报 target-occupied 且定位步骤', () => {
    const s = getScenario('swap-pair');
    const p = previewFor('swap-pair');
    const plan = buildPlan({ scenarioId: s.id, caseMode: s.caseMode, keepExtension: true, files: s.files, preview: p, rules: s.rules, overrides: s.overrides, orderIds: s.selectedIds });
    const change = makeExternalChange(plan);
    expect(change.type).toBe('add');
    if (change.type !== 'add') throw new Error('expected add change');
    const changedFiles = [...s.files, change.file];
    const problems = checkPlanStale(plan, changedFiles);
    const blocked = problems.filter((x) => x.code === 'target-occupied');
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked[0].stepNo).toBe(plan.steps[plan.steps.length - 1].no);
    // 还原目录后检查通过
    const fresh = checkPlanStale(plan, s.files);
    expect(fresh.filter((x) => x.code !== 'extra-file' && x.code !== 'dir-drift')).toEqual([]);
  });

  it('编号重算差异通过 previousRuleNames 标出', () => {
    const s = getScenario('free-play');
    const os1 = sortFiles(s.files, 'order').filter((f) => s.selectedIds.includes(f.id));
    const p1 = computePreview({ files: s.files, orderedSelected: os1, rules: s.rules, overrides: {}, caseMode: s.caseMode, keepExtension: true });
    // 按文件名排序后，选中项顺序变化
    const os2 = sortFiles(s.files, 'name').filter((f) => s.selectedIds.includes(f.id));
    const prevMap: Record<string, string> = {};
    p1.rows.forEach((r) => {
      prevMap[r.id] = r.ruleName;
    });
    const p2 = computePreview({ files: s.files, orderedSelected: os2, rules: s.rules, overrides: {}, caseMode: s.caseMode, keepExtension: true, previousRuleNames: prevMap });
    const changed = p2.rows.filter((r) => r.changedFrom);
    expect(changed.length).toBeGreaterThan(0);
    // 手填覆盖不参与规则结果差异，且仍按 id 跟随
    const withOverride = computePreview({
      files: s.files,
      orderedSelected: os2,
      rules: s.rules,
      overrides: { 'f-2': 'hand_made.png' },
      caseMode: s.caseMode,
      keepExtension: true,
    });
    const row2 = withOverride.rows.find((r) => r.id === 'f-2')!;
    expect(row2.manual).toBe(true);
    expect(row2.targetName).toBe('hand_made.png');
  });
});
