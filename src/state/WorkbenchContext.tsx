import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  applyStep,
  createExecution,
  movedItemSummary,
  rollbackExecution,
} from '../engine/exec';
import {
  blockingStale,
  buildPlan,
  checkPlanStale,
  computePreview,
  filterFiles,
  sortFiles,
} from '../engine/rename';
import { SCENARIOS, getScenario, makeExternalChange, rid, type ExternalChange, type Scenario } from '../engine/scenarios';
import { addRecord, deleteRecord as deleteRecordStorage, loadRecords, clearRecords as clearRecordsStorage } from '../engine/storage';
import type {
  CaseMode,
  ExecutionState,
  FakeFile,
  OverrideMap,
  PracticeRecord,
  Rule,
  RuleKind,
  RenamePlan,
  SortKey,
  StaleProblem,
} from '../engine/types';

type View = 'bench' | 'records';
type Tab = 'preview' | 'plan';
type DiffMap = Record<string, { from: string; to: string }>;

interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'error' | 'success';
}

interface WorkbenchApi {
  // 视图
  view: View;
  setView: (v: View) => void;
  tab: Tab;
  setTab: (t: Tab) => void;
  toast: Toast | null;
  notify: (message: string, tone?: Toast['tone']) => void;

  // 场景与目录
  scenarios: Scenario[];
  scenarioId: string;
  scenario: Scenario;
  originFiles: FakeFile[];
  dirFiles: FakeFile[];
  selected: Set<string>;
  toggleSelect: (id: string) => void;
  selectAllFiltered: () => void;
  clearSelection: () => void;
  selectedCount: number;
  caseMode: CaseMode;
  setCaseMode: (m: CaseMode) => void;
  sortKey: SortKey;
  changeSort: (k: SortKey) => void;
  dirQuery: string;
  setDirQuery: (q: string) => void;
  filteredDir: FakeFile[];
  sortedDir: FakeFile[];
  loadScenario: (id: string) => void;
  resetDirectory: () => void;
  externalChange: ExternalChange | null;
  applyExternalChange: () => void;
  revertExternalChange: () => void;

  // 规则
  rules: Rule[];
  addRule: (kind: RuleKind) => void;
  updateRule: (id: string, patch: Record<string, unknown>) => void;
  removeRule: (id: string) => void;
  moveRule: (id: string, dir: -1 | 1) => void;
  keepExtension: boolean;
  setKeepExtension: (v: boolean) => void;

  // 覆盖与差异
  overrides: OverrideMap;
  setOverrideBase: (id: string, base: string) => void;
  setOverrideFull: (id: string, full: string) => void;
  resetOverride: (id: string) => void;
  resetAllOverrides: () => void;
  renumberDiffs: DiffMap;
  clearRenumberDiffs: () => void;

  // 预览
  preview: ReturnType<typeof computePreview>;
  orderedSelected: FakeFile[];

  // 计划
  plan: RenamePlan | null;
  planStale: StaleProblem[];
  blockingStaleList: StaleProblem[];
  planDirty: boolean;
  generatePlan: () => RenamePlan | null;

  // 执行
  exec: ExecutionState | null;
  failureStepNo: number | null;
  setFailureStepNo: (n: number | null) => void;
  startRun: (failureOverride?: number | null) => void;
  pauseRun: () => void;
  resumeRun: () => void;
  stepOnce: () => void;
  rollback: () => void;
  movedSummary: ReturnType<typeof movedItemSummary>;
  isAutoRunning: boolean;

  // 记录
  records: PracticeRecord[];
  selectedRecordId: string | null;
  setSelectedRecordId: (id: string | null) => void;
  saveCurrentRecord: (note?: string) => void;
  removeRecord: (id: string) => void;
  clearAllRecords: () => void;
}

const WorkbenchContext = createContext<WorkbenchApi | null>(null);

function cloneFiles(files: FakeFile[]): FakeFile[] {
  return files.map((f) => ({ ...f }));
}

/** 载入场景时按其预置配置直接生成清单（有错误级冲突时返回 null，留给用户修正） */
function autoBuildPlan(s: Scenario): RenamePlan | null {
  const ordered = sortFiles(s.files, s.sortKey).filter((f) => s.selectedIds.includes(f.id));
  if (ordered.length === 0) return null;
  const rules = s.rules.map((r) => ({ ...r }));
  const overrides = { ...s.overrides };
  const files = cloneFiles(s.files);
  const preview = computePreview({
    files,
    orderedSelected: ordered,
    rules,
    overrides,
    caseMode: s.caseMode,
    keepExtension: true,
  });
  if (preview.hasError) return null;
  return buildPlan({
    scenarioId: s.id,
    caseMode: s.caseMode,
    keepExtension: true,
    files,
    preview,
    rules,
    overrides,
    orderIds: ordered.map((f) => f.id),
  });
}

function defaultRulesFor(kind: RuleKind): Rule {
  const id = rid('rule');
  switch (kind) {
    case 'stripPrefix':
      return { id, kind, enabled: true, text: '' };
    case 'stripSuffix':
      return { id, kind, enabled: true, text: '' };
    case 'replace':
      return { id, kind, enabled: true, find: '', replacement: '', caseSensitive: false };
    case 'number':
      return { id, kind, enabled: true, placement: 'suffix', start: 1, step: 1, pad: 2, separator: '_' };
  }
}

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const first = SCENARIOS[0];

  const [view, setView] = useState<View>('bench');
  const [tab, setTab] = useState<Tab>('preview');
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [scenarioId, setScenarioId] = useState(first.id);
  const [scenario, setScenario] = useState<Scenario>(first);
  const [originFiles, setOriginFiles] = useState<FakeFile[]>(() => cloneFiles(first.files));
  const [dirFiles, setDirFiles] = useState<FakeFile[]>(() => cloneFiles(first.files));
  const [selected, setSelected] = useState<Set<string>>(() => new Set(first.selectedIds));
  const [rules, setRules] = useState<Rule[]>(() => first.rules.map((r) => ({ ...r })));
  const [overrides, setOverrides] = useState<OverrideMap>(() => ({ ...first.overrides }));
  const [caseMode, setCaseMode] = useState<CaseMode>(first.caseMode);
  const [sortKey, setSortKey] = useState<SortKey>(first.sortKey);
  const [dirQuery, setDirQuery] = useState('');
  const [keepExtension, setKeepExtension] = useState(true);
  const [renumberDiffs, setRenumberDiffs] = useState<DiffMap>({});
  const pendingDiffBaseline = useRef<Record<string, string> | null>(null);

  const [plan, setPlan] = useState<RenamePlan | null>(null);
  const [exec, setExec] = useState<ExecutionState | null>(null);
  const [failureStepNo, setFailureStepNo] = useState<number | null>(first.presetFailure ?? null);
  const [externalChange, setExternalChange] = useState<ExternalChange | null>(null);
  const [isAutoRunning, setIsAutoRunning] = useState(false);

  const [records, setRecords] = useState<PracticeRecord[]>(() => loadRecords());
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);

  // —— 供定时器读取的最新状态引用 ——
  const dirRef = useRef(dirFiles);
  dirRef.current = dirFiles;
  const execRef = useRef(exec);
  execRef.current = exec;
  const planRef = useRef(plan);
  planRef.current = plan;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify = useCallback((message: string, tone: Toast['tone'] = 'info') => {
    setToast({ id: Date.now(), message, tone });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setIsAutoRunning(false);
  }, []);

  useEffect(() => () => clearTimer(), [clearTimer]);

  // —— 派生目录顺序 ——
  const sortedDir = useMemo(() => sortFiles(dirFiles, sortKey), [dirFiles, sortKey]);
  const filteredDir = useMemo(() => filterFiles(sortedDir, dirQuery), [sortedDir, dirQuery]);
  const orderedSelected = useMemo(
    () => sortedDir.filter((f) => selected.has(f.id)),
    [sortedDir, selected],
  );

  // —— 实时预览 ——
  const preview = useMemo(
    () =>
      computePreview({
        files: dirFiles,
        orderedSelected,
        rules,
        overrides,
        caseMode,
        keepExtension,
      }),
    [dirFiles, orderedSelected, rules, overrides, caseMode, keepExtension],
  );

  // 排序变化后，用捕获的旧规则结果生成“编号变动”标记
  useEffect(() => {
    const base = pendingDiffBaseline.current;
    if (!base) return;
    const diffs: DiffMap = {};
    for (const r of preview.rows) {
      const old = base[r.id];
      if (old && old !== r.ruleName) diffs[r.id] = { from: old, to: r.ruleName };
    }
    setRenumberDiffs(diffs);
    pendingDiffBaseline.current = null;
  }, [preview]);

  const changeSort = useCallback(
    (k: SortKey) => {
      if (k === sortKey) return;
      const base: Record<string, string> = {};
      preview.rows.forEach((r) => {
        base[r.id] = r.ruleName;
      });
      pendingDiffBaseline.current = base;
      setSortKey(k);
    },
    [sortKey, preview.rows],
  );

  const clearRenumberDiffs = useCallback(() => setRenumberDiffs({}), []);

  // —— 选择 ——
  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectAllFiltered = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      filteredDir.forEach((f) => next.add(f.id));
      return next;
    });
  }, [filteredDir]);

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  // —— 规则编辑 ——
  const addRule = useCallback((kind: RuleKind) => {
    setRules((rs) => [...rs, defaultRulesFor(kind)]);
  }, []);

  const updateRule = useCallback((id: string, patch: Record<string, unknown>) => {
    setRules((rs) => rs.map((r) => (r.id === id ? ({ ...r, ...patch } as Rule) : r)));
  }, []);

  const removeRule = useCallback((id: string) => {
    setRules((rs) => rs.filter((r) => r.id !== id));
  }, []);

  const moveRule = useCallback((id: string, dir: -1 | 1) => {
    setRules((rs) => {
      const i = rs.findIndex((r) => r.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= rs.length) return rs;
      const next = rs.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }, []);

  // —— 手工目标名（以 id 为键，排序/筛选/换序都不丢） ——
  const setOverrideBase = useCallback(
    (id: string, base: string) => {
      const f = dirRef.current.find((x) => x.id === id);
      const ext = f ? f.name.slice(f.name.lastIndexOf('.')) : '';
      setOverrides((o) => ({ ...o, [id]: `${base}${ext}` }));
    },
    [],
  );

  const setOverrideFull = useCallback((id: string, full: string) => {
    setOverrides((o) => ({ ...o, [id]: full }));
  }, []);

  const resetOverride = useCallback((id: string) => {
    setOverrides((o) => {
      const next = { ...o };
      delete next[id];
      return next;
    });
  }, []);

  const resetAllOverrides = useCallback(() => setOverrides({}), []);

  // —— 场景加载 / 目录重置 / 外部变化 ——
  const loadScenario = useCallback(
    (id: string) => {
      const s = getScenario(id);
      clearTimer();
      const files = cloneFiles(s.files);
      setScenarioId(s.id);
      setScenario(s);
      setOriginFiles(cloneFiles(s.files));
      setDirFiles(files);
      dirRef.current = files;
      setSelected(new Set(s.selectedIds));
      setRules(s.rules.map((r) => ({ ...r })));
      setOverrides({ ...s.overrides });
      setCaseMode(s.caseMode);
      setSortKey(s.sortKey);
      setDirQuery('');
      setKeepExtension(true);
      setRenumberDiffs({});
      pendingDiffBaseline.current = null;
      const autoPlan = autoBuildPlan(s);
      setPlan(autoPlan);
      planRef.current = autoPlan;
      setExec(null);
      execRef.current = null;
      setFailureStepNo(s.presetFailure ?? null);
      setExternalChange(null);
      setSelectedRecordId(null);
      setTab(s.presetFailure != null ? 'plan' : 'preview');
      notify(`已载入示例：${s.title}${autoPlan ? `（已预生成 ${autoPlan.steps.length} 步清单）` : '（存在待修正冲突）'}`, 'success');
    },
    [clearTimer, notify],
  );

  const resetDirectory = useCallback(() => {
    clearTimer();
    const files = cloneFiles(originFiles);
    setDirFiles(files);
    dirRef.current = files;
    setExternalChange(null);
    setPlan(null);
    planRef.current = null;
    setExec(null);
    execRef.current = null;
    notify('模拟目录已恢复为该场景的初始假数据');
  }, [clearTimer, originFiles, notify]);

  const applyExternalChange = useCallback(() => {
    const p = planRef.current;
    if (!p) {
      notify('请先在预览页生成有序执行清单，再模拟目录变化', 'error');
      setTab('preview');
      return;
    }
    const change = makeExternalChange(p);
    if (change.type === 'add') {
      const next = [...dirRef.current, change.file];
      setDirFiles(next);
      dirRef.current = next;
    } else if (change.type === 'rename') {
      const next = dirRef.current.map((f) => (f.id === change.id ? { ...f, name: change.name } : f));
      setDirFiles(next);
      dirRef.current = next;
    } else {
      const next = dirRef.current.filter((f) => f.id !== change.id);
      setDirFiles(next);
      dirRef.current = next;
    }
    setExternalChange(change);
    notify(change.reason, 'error');
  }, [notify]);

  const revertExternalChange = useCallback(() => {
    const change = externalChange;
    if (!change) return;
    if (change.type === 'add') {
      const next = dirRef.current.filter((f) => f.id !== change.file.id);
      setDirFiles(next);
      dirRef.current = next;
    } else if (change.type === 'rename') {
      // 逆操作：把名字改回 change 之前——外部改动剧本只做 add，这里保留通用处理
      const original = originFiles.find((f) => f.id === change.id);
      const next = dirRef.current.map((f) => (f.id === change.id && original ? { ...f, name: original.name } : f));
      setDirFiles(next);
      dirRef.current = next;
    } else if (change.type === 'remove') {
      const restored = originFiles.find((f) => f.id === change.id);
      if (restored) {
        const next = [...dirRef.current, { ...restored }];
        setDirFiles(next);
        dirRef.current = next;
      }
    }
    setExternalChange(null);
    notify('已撤销这次模拟的外部目录改动');
  }, [externalChange, originFiles, notify]);

  // —— 计划 ——
  const planStale = useMemo(() => (plan ? checkPlanStale(plan, dirFiles) : []), [plan, dirFiles]);
  const blockingStaleList = useMemo(() => blockingStale(planStale), [planStale]);

  const planSignature = useMemo(
    () =>
      plan
        ? JSON.stringify({
            c: plan.caseMode,
            k: plan.keepExtension,
            r: plan.rules,
            o: plan.overrides,
            ord: plan.orderIds,
          })
        : null,
    [plan],
  );
  const currentSignature = useMemo(
    () =>
      JSON.stringify({
        c: caseMode,
        k: keepExtension,
        r: rules,
        o: overrides,
        ord: orderedSelected.map((f) => f.id),
      }),
    [caseMode, keepExtension, rules, overrides, orderedSelected],
  );
  const planDirty = plan !== null && planSignature !== currentSignature;

  const generatePlan = useCallback((): RenamePlan | null => {
    if (preview.hasError) {
      const firstErr = preview.issues.find((i) => i.level === 'error');
      notify(`预览还有 ${preview.issues.filter((i) => i.level === 'error').length} 个错误级问题：${firstErr?.title ?? ''}，请先修正`, 'error');
      setTab('preview');
      return null;
    }
    if (orderedSelected.length === 0) {
      notify('还没有勾选任何文件', 'error');
      return null;
    }
    const p = buildPlan({
      scenarioId: scenarioId,
      caseMode,
      keepExtension,
      files: dirFiles,
      preview,
      rules,
      overrides,
      orderIds: orderedSelected.map((f) => f.id),
    });
    setPlan(p);
    planRef.current = p;
    setExec(null);
    execRef.current = null;
    setTab('plan');
    notify(`已生成 ${p.steps.length} 步有序改名清单`, 'success');
    return p;
  }, [preview, orderedSelected, scenarioId, caseMode, keepExtension, dirFiles, rules, overrides, notify]);

  // —— 执行驱动 ——
  const commit = useCallback((nextExec: ExecutionState, nextFiles: FakeFile[]) => {
    execRef.current = nextExec;
    setExec(nextExec);
    dirRef.current = nextFiles;
    setDirFiles(nextFiles);
  }, []);

  const advanceOne = useCallback((): boolean => {
    const e = execRef.current;
    const p = planRef.current;
    if (!e || !p) return false;
    if (e.status === 'failed' || e.status === 'completed' || e.status === 'rolledback') return false;
    const nextNo = e.records.findIndex((r) => r.status === 'pending') + 1;
    if (nextNo <= 0) return false;
    const wasPaused = e.status === 'paused';
    const out = applyStep(dirRef.current, e, nextNo);
    if (out.ok && wasPaused && out.exec.status === 'running') {
      commit({ ...out.exec, status: 'paused' }, out.files);
    } else {
      commit(out.exec, out.files);
    }
    return out.ok;
  }, [commit]);

  const scheduleAuto = useCallback(() => {
    clearTimer();
    setIsAutoRunning(true);
    const tick = () => {
      advanceOne();
      const e = execRef.current;
      if (e && e.status === 'running') {
        timerRef.current = setTimeout(tick, 720);
      } else {
        setIsAutoRunning(false);
        timerRef.current = null;
      }
    };
    timerRef.current = setTimeout(tick, 420);
  }, [advanceOne, clearTimer]);

  const startRun = useCallback(
    (failureOverride?: number | null) => {
      // 若没有新清单或清单已因编辑过期，先按当前预览生成
      let p = planRef.current;
      if (!p || planDirty) {
        p = generatePlan();
        if (!p) return;
      }
      const stale = blockingStale(checkPlanStale(p, dirRef.current));
      if (stale.length > 0) {
        notify('清单与当前目录不一致，请先处理「计划失效」问题（撤销外部改动或重新生成清单）', 'error');
        setTab('plan');
        return;
      }
      const injected = failureOverride !== undefined ? failureOverride : failureStepNo;
      const fe = injected != null && injected >= 1 && injected <= p.steps.length ? injected : null;
      const e = createExecution(p, fe);
      commit(e, dirRef.current);
      setTab('plan');
      scheduleAuto();
    },
    [planDirty, generatePlan, failureStepNo, commit, scheduleAuto, notify],
  );

  const pauseRun = useCallback(() => {
    clearTimer();
    const e = execRef.current;
    if (e && e.status === 'running') {
      const next = { ...e, status: 'paused' as const };
      execRef.current = next;
      setExec(next);
    }
  }, [clearTimer]);

  const resumeRun = useCallback(() => {
    const e = execRef.current;
    if (!e || e.status !== 'paused') return;
    const next = { ...e, status: 'running' as const };
    execRef.current = next;
    setExec(next);
    scheduleAuto();
  }, [scheduleAuto]);

  const stepOnceAction = useCallback(() => {
    clearTimer();
    advanceOne();
  }, [advanceOne, clearTimer]);

  const rollbackAction = useCallback(() => {
    const p = planRef.current;
    const e = execRef.current;
    if (!p || !e || e.applied.length === 0) {
      notify('还没有已执行的步骤可以撤回', 'error');
      return;
    }
    clearTimer();
    const { files, report } = rollbackExecution(dirRef.current, e, p, originFiles);
    const nextExec: ExecutionState = { ...e, status: 'rolledback', rollback: report };
    commit(nextExec, files);
    notify(report.ok ? '撤回完成：文件名与对应关系已逐项核对一致' : '撤回完成，但核对发现问题，请查看报告', report.ok ? 'success' : 'error');
  }, [clearTimer, commit, originFiles, notify]);

  const movedSummary = useMemo(() => {
    if (!plan || !exec) return [];
    return movedItemSummary(dirFiles, plan, exec);
  }, [plan, exec, dirFiles]);

  // —— 记录 ——
  const saveCurrentRecord = useCallback(
    (note?: string) => {
      const p = planRef.current;
      if (!p) {
        notify('请先生成清单再保存练习记录', 'error');
        return;
      }
      const e = execRef.current;
      const finalNames: Record<string, string> = {};
      dirRef.current.forEach((f) => {
        finalNames[f.id] = f.name;
      });
      const record: PracticeRecord = {
        id: `rec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        savedAt: Date.now(),
        scenarioId: scenarioId,
        scenarioTitle: scenario.title,
        caseMode: p.caseMode,
        rules: p.rules,
        overrides: p.overrides,
        previewSnapshot: p.preview.rows.map((r) => ({ ...r, issues: r.issues.map((i) => ({ ...i })) })),
        stepsSnapshot: p.steps.map((s) => ({ ...s })),
        execution: {
          failureStepNo: e?.failureStepNo ?? null,
          status: e?.status ?? 'idle',
          records: e?.records ?? p.steps.map((step) => ({ step, status: 'pending' as const })),
          applied: e?.applied ?? [],
          rollback: e?.rollback,
          finalNames,
        },
        originFiles: cloneFiles(originFiles),
        note,
      };
      setRecords(addRecord(record));
      setSelectedRecordId(record.id);
      notify('练习记录已保存，可在「练习记录」中对照原预览与实做结果', 'success');
    },
    [scenarioId, scenario.title, originFiles, notify],
  );

  const removeRecordAction = useCallback((id: string) => {
    setRecords(deleteRecordStorage(id));
    setSelectedRecordId((cur) => (cur === id ? null : cur));
  }, []);

  const clearAllRecordsAction = useCallback(() => {
    clearRecordsStorage();
    setRecords([]);
    setSelectedRecordId(null);
  }, []);

  const api: WorkbenchApi = {
    view,
    setView,
    tab,
    setTab,
    toast,
    notify,
    scenarios: SCENARIOS,
    scenarioId,
    scenario,
    originFiles,
    dirFiles,
    selected,
    toggleSelect,
    selectAllFiltered,
    clearSelection,
    selectedCount: selected.size,
    caseMode,
    setCaseMode,
    sortKey,
    changeSort,
    dirQuery,
    setDirQuery,
    filteredDir,
    sortedDir,
    loadScenario,
    resetDirectory,
    externalChange,
    applyExternalChange,
    revertExternalChange,
    rules,
    addRule,
    updateRule,
    removeRule,
    moveRule,
    keepExtension,
    setKeepExtension,
    overrides,
    setOverrideBase,
    setOverrideFull,
    resetOverride,
    resetAllOverrides,
    renumberDiffs,
    clearRenumberDiffs,
    preview,
    orderedSelected,
    plan,
    planStale,
    blockingStaleList,
    planDirty,
    generatePlan,
    exec,
    failureStepNo,
    setFailureStepNo,
    startRun,
    pauseRun,
    resumeRun,
    stepOnce: stepOnceAction,
    rollback: rollbackAction,
    movedSummary,
    isAutoRunning,
    records,
    selectedRecordId,
    setSelectedRecordId,
    saveCurrentRecord,
    removeRecord: removeRecordAction,
    clearAllRecords: clearAllRecordsAction,
  };

  return <WorkbenchContext.Provider value={api}>{children}</WorkbenchContext.Provider>;
}

export function useWorkbench(): WorkbenchApi {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) throw new Error('useWorkbench must be used within WorkbenchProvider');
  return ctx;
}
