import { isTempName } from './rename';
import type {
  AppliedOp,
  ExecutionState,
  FakeFile,
  RollbackReport,
  RenamePlan,
  StepRecord,
  VerificationItem,
} from './types';

/** 依据清单创建一次执行；failureStepNo 为 1-based 步骤号，null 表示不注入失败 */
export function createExecution(plan: RenamePlan, failureStepNo: number | null): ExecutionState {
  const records: StepRecord[] = plan.steps.map((step) => ({ step, status: 'pending' }));
  return {
    planId: plan.id,
    status: 'idle',
    records,
    applied: [],
    failureStepNo,
    startedAt: Date.now(),
  };
}

export type StepOutcome =
  | { ok: true; files: FakeFile[]; exec: ExecutionState; appliedOp: AppliedOp }
  | { ok: false; files: FakeFile[]; exec: ExecutionState; error: string; failedNo: number };

/**
 * 应用清单中的第 stepNo 步（1-based）。
 * - 若该步被指定为失败注入点：不改动目录，记录失败，执行状态置 failed。
 * - 若起点名与当前目录不一致：视为计划失效，同样失败且不改动。
 */
export function applyStep(files: FakeFile[], exec: ExecutionState, stepNo: number): StepOutcome {
  const idx = stepNo - 1;
  const record = exec.records[idx];
  if (!record) {
    return { ok: false, files, exec, error: `第 ${stepNo} 步不存在`, failedNo: stepNo };
  }
  const step = record.step;
  const target = files.find((f) => f.id === step.fileId);

  const baseRecords = exec.records.map((r, i) => (i === idx ? { ...r, status: 'running' as const } : r));

  if (!target) {
    const error = `第 ${stepNo} 步找不到文件 ${step.fileId}，计划已失效`;
    const records = baseRecords.map((r, i) => (i === idx ? { ...r, status: 'failed' as const, error } : r));
    const nextExec: ExecutionState = {
      ...exec,
      records,
      status: 'failed',
      failureMessage: error,
      failedAtStepNo: stepNo,
      finishedAt: Date.now(),
    };
    return { ok: false, files, exec: nextExec, error, failedNo: stepNo };
  }

  if (target.name !== step.from) {
    const error = `第 ${stepNo} 步起点核对失败：清单要求「${step.from}」，目录中当前是「${target.name}」，计划已经不成立`;
    const records = baseRecords.map((r, i) => (i === idx ? { ...r, status: 'failed' as const, error } : r));
    const nextExec: ExecutionState = {
      ...exec,
      records,
      status: 'failed',
      failureMessage: error,
      failedAtStepNo: stepNo,
      finishedAt: Date.now(),
    };
    return { ok: false, files, exec: nextExec, error, failedNo: stepNo };
  }

  // 模拟指定步骤失败（例如权限/占用/磁盘错误），改名不生效
  if (exec.failureStepNo === stepNo) {
    const error = `模拟故障：第 ${stepNo} 步「${step.title}」执行失败（模拟：文件被占用 / 权限不足），本步改名未生效`;
    const records = baseRecords.map((r, i) => (i === idx ? { ...r, status: 'failed' as const, error } : r));
    const nextExec: ExecutionState = {
      ...exec,
      records,
      status: 'failed',
      failureMessage: error,
      failedAtStepNo: stepNo,
      finishedAt: Date.now(),
    };
    return { ok: false, files, exec: nextExec, error, failedNo: stepNo };
  }

  const nextFiles = files.map((f) => (f.id === step.fileId ? { ...f, name: step.to } : f));
  const op: AppliedOp = { stepNo, fileId: step.fileId, from: step.from, to: step.to };
  const records = exec.records.map((r, i) => (i === idx ? { ...r, status: 'done' as const } : r));
  const allDone = records.every((r) => r.status === 'done');
  const nextExec: ExecutionState = {
    ...exec,
    records,
    applied: [...exec.applied, op],
    status: allDone ? 'completed' : 'running',
    finishedAt: allDone ? Date.now() : undefined,
  };
  return { ok: true, files: nextFiles, exec: nextExec, appliedOp: op };
}

function verifyMapping(files: FakeFile[], expected: Record<string, string>): VerificationItem[] {
  const byId = new Map(files.map((f) => [f.id, f.name]));
  return Object.entries(expected).map(([id, expectedName]) => {
    const actual = byId.get(id);
    return { id, expected: expectedName, actual: actual ?? '<文件缺失>', ok: actual === expectedName };
  });
}

/**
 * 撤回本次执行：按已成功操作的逆序逐个反向改名。
 * 计划保证任一时刻文件名唯一，因此逆序还原是精确的；随后核对映射与临时名残留。
 */
export function rollbackExecution(
  files: FakeFile[],
  exec: ExecutionState,
  plan: RenamePlan,
  originFiles: FakeFile[],
): { files: FakeFile[]; report: RollbackReport } {
  let current = files.map((f) => ({ ...f }));
  const reversedOps = [...exec.applied].sort((a, b) => b.stepNo - a.stepNo);

  for (const op of reversedOps) {
    const f = current.find((x) => x.id === op.fileId);
    if (!f) continue;
    // 正常情况下当前名应等于 op.to（后续同文件操作已先被反向）
    f.name = op.from;
  }

  const baselineCheck = verifyMapping(current, plan.baseline);
  const baselineOk = baselineCheck.every((i) => i.ok);

  const originExpected: Record<string, string> = {};
  for (const f of originFiles) originExpected[f.id] = f.name;
  const originCheck = verifyMapping(current, originExpected);
  const originOk = originCheck.every((i) => i.ok);

  const tempResidue = current.map((f) => f.name).filter(isTempName);
  const tempClean = tempResidue.length === 0;

  // 额外核对：目录中名字没有重复（id→name 一一对应）
  const nameCounts = new Map<string, number>();
  for (const f of current) nameCounts.set(f.name, (nameCounts.get(f.name) ?? 0) + 1);
  const duplicateNames = [...nameCounts.entries()].filter(([, n]) => n > 1).map(([n]) => n);

  const ok = baselineOk && tempClean && duplicateNames.length === 0;
  const summary = ok
    ? `已按 ${reversedOps.length} 个已执行操作的逆序全部撤回：${baselineCheck.length} 个文件的 id↔文件名 与执行前基线完全一致，无临时名残留，无重名。`
    : `撤回完成但核对发现问题：基线一致=${baselineOk}，原始目录一致=${originOk}，临时名残留=${tempResidue.length}，重名=${duplicateNames.join('、') || '无'}。`;

  const report: RollbackReport = {
    rolledBackSteps: reversedOps.length,
    reversedOps,
    baselineCheck,
    baselineOk,
    originCheck,
    originOk,
    tempResidue,
    tempClean,
    ok,
    summary,
  };
  return { files: current, report };
}

/** 执行途中“哪些项已经动过”的摘要：每个参与文件当前名 vs 计划起点名 */
export function movedItemSummary(files: FakeFile[], plan: RenamePlan, exec: ExecutionState) {
  const movedIds = new Set(exec.applied.map((op) => op.fileId));
  return plan.steps
    .map((step) => {
      const f = files.find((x) => x.id === step.fileId);
      return {
        fileId: step.fileId,
        original: plan.baseline[step.fileId] ?? step.from,
        current: f?.name ?? '<缺失>',
        target: plan.targets[step.fileId],
        moved: movedIds.has(step.fileId),
        lastStepNo: Math.max(0, ...exec.applied.filter((op) => op.fileId === step.fileId).map((op) => op.stepNo)),
      };
    })
    .filter((v, i, arr) => arr.findIndex((x) => x.fileId === v.fileId) === i);
}
