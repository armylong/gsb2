import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  guessDelimiter,
  parseCSV,
  type CsvParseResult,
  type DelimiterGuess,
} from './lib/csv';
import { BUILTIN_SAMPLES } from './lib/samples';
import {
  assessSource,
  buildAcceptedCsv,
  buildExcludedCsv,
  buildMerge,
  createSource as createSourceConfig,
  headerFields,
  mappingByHeaderName,
  selfCheckExport,
  suggestMapping,
  type DateMode,
  type MergeModel,
  type ReadingMode,
  type RoleKey,
  type RoleMapping,
  type RowAssessment,
  type SelfCheckResult,
  type SourceBundle,
  type SourceConfig,
  type SourceId,
  SOURCE_IDS,
} from './lib/model';

const STORAGE_KEY = 'manual-measure-csv-review-v1';

export interface DecisionSnapshot {
  groupId: string;
  prev: string | null;
}

export interface LocateRequest {
  sourceId: SourceId;
  recordIndex: number;
  nonce: number;
}

interface PersistedShape {
  sources: Record<SourceId, SourceConfig>;
  decisions: Record<string, string>;
  history: DecisionSnapshot[];
  step: number;
  /** 本次会话（含历史）导航到过的最远步骤，用于步骤条对勾 */
  reachedStep: number;
  activeSource: SourceId;
}

interface ToastState {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'warn';
}

interface WorkspaceApi extends PersistedShape {
  parsed: Record<SourceId, CsvParseResult | null>;
  guesses: Record<SourceId, DelimiterGuess | null>;
  assessments: Record<SourceId, RowAssessment[]>;
  bundles: SourceBundle[];
  merge: MergeModel;
  acceptedCsv: string;
  excludedCsv: string;
  selfCheck: SelfCheckResult;
  buffers: Record<SourceId, ArrayBuffer | null>;
  locateReq: LocateRequest | null;
  toast: ToastState | null;
  goStep: (step: number) => void;
  setActiveSource: (id: SourceId) => void;
  loadBuiltin: (id: SourceId) => void;
  loadFile: (id: SourceId, file: File) => Promise<void>;
  changeEncoding: (id: SourceId, encoding: 'utf-8' | 'gbk') => void;
  pasteText: (id: SourceId, text: string) => void;
  clearSource: (id: SourceId) => void;
  setDelimiterOverride: (id: SourceId, delimiter: string | null) => void;
  setMappingRole: (id: SourceId, role: RoleKey, index: number | null) => void;
  applyMapping: (id: SourceId, mapping: RoleMapping) => void;
  applyMappingByName: (targetId: SourceId, fromId: SourceId) => void;
  setDateMode: (id: SourceId, mode: DateMode) => void;
  setReadingMode: (id: SourceId, mode: ReadingMode) => void;
  decide: (groupId: string, entryId: string) => void;
  undoGroup: (groupId: string) => void;
  undoLast: () => void;
  resolveAll: (keep: SourceId) => void;
  resetDecisions: () => void;
  locateRecord: (sourceId: SourceId, recordIndex: number) => void;
  notify: (text: string, tone?: ToastState['tone']) => void;
  resetAll: () => void;
}

const WorkspaceContext = createContext<WorkspaceApi | null>(null);

function freshState(): PersistedShape {
  return {
    sources: { A: createSourceConfig('A'), B: createSourceConfig('B') },
    decisions: {},
    history: [],
    step: 0,
    reachedStep: 0,
    activeSource: 'A',
  };
}

function loadPersisted(): PersistedShape {
  const fresh = freshState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fresh;
    const parsed = JSON.parse(raw) as Partial<PersistedShape>;
    const sources = { ...fresh.sources };
    for (const id of SOURCE_IDS) {
      const saved = parsed.sources?.[id];
      if (saved && typeof saved.rawText === 'string') {
        sources[id] = { ...createSourceConfig(id), ...saved, id };
      }
    }
    return {
      sources,
      decisions: parsed.decisions && typeof parsed.decisions === 'object' ? parsed.decisions : {},
      history: Array.isArray(parsed.history) ? parsed.history.slice(-50) : [],
      step: typeof parsed.step === 'number' ? Math.min(4, Math.max(0, parsed.step)) : 0,
      reachedStep: typeof parsed.reachedStep === 'number' ? Math.min(4, Math.max(0, parsed.reachedStep)) : 0,
      activeSource: parsed.activeSource === 'B' ? 'B' : 'A',
    };
  } catch {
    return fresh;
  }
}

function decodeBuffer(buffer: ArrayBuffer, encoding: 'utf-8' | 'gbk'): string {
  try {
    return new TextDecoder(encoding === 'gbk' ? 'gbk' : 'utf-8').decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/** 载入新原稿后：按自动猜测的分隔符解析并给出列名建议对应。 */
function mappingForText(text: string): RoleMapping {
  if (!text) return { date: null, sample: null, reading: null };
  const guess = guessDelimiter(text);
  const parsed = parseCSV(text, guess.delimiter);
  return suggestMapping(headerFields(parsed));
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PersistedShape>(loadPersisted);
  const [buffers, setBuffers] = useState<Record<SourceId, ArrayBuffer | null>>({ A: null, B: null });
  const [locateReq, setLocateReq] = useState<LocateRequest | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<number | null>(null);
  const locateNonce = useRef(0);

  const notify = useCallback((text: string, tone: ToastState['tone'] = 'info') => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // 持久化（配额不足时静默降级为仅本次会话有效）
  const persist = useCallback((next: PersistedShape) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* 文本过大或隐私模式：忽略 */
    }
  }, []);

  const updateSource = useCallback((id: SourceId, patch: Partial<SourceConfig>) => {
    setState((prev) => {
      const next: PersistedShape = {
        ...prev,
        sources: { ...prev.sources, [id]: { ...prev.sources[id], ...patch } },
      };
      persist(next);
      return next;
    });
  }, [persist]);

  const goStep = useCallback((step: number) => {
    setState((prev) => {
      const next: PersistedShape = { ...prev, step, reachedStep: Math.max(prev.reachedStep, step) };
      persist(next);
      return next;
    });
  }, [persist]);

  const setActiveSource = useCallback((activeSource: SourceId) => {
    setState((prev) => {
      const next = { ...prev, activeSource };
      persist(next);
      return next;
    });
  }, [persist]);

  const loadBuiltin = useCallback((id: SourceId) => {
    const sample = BUILTIN_SAMPLES[id];
    const shortTitle = sample.title.replace(/^样稿[^·]+·\s*/, '').trim();
    setBuffers((b) => ({ ...b, [id]: null }));
    updateSource(id, {
      rawText: sample.text,
      fileName: `内置样稿${id}（${shortTitle}）.csv`,
      encoding: 'utf-8',
      delimiterOverride: null,
      mapping: mappingForText(sample.text),
    });
    notify(`已载入${sample.title}：${sample.summary.slice(0, 28)}…`, 'success');
  }, [notify, updateSource]);

  const loadFile = useCallback(async (id: SourceId, file: File) => {
    const buffer = await file.arrayBuffer();
    setBuffers((b) => ({ ...b, [id]: buffer }));
    const encoding = state.sources[id].encoding;
    const text = decodeBuffer(buffer, encoding);
    updateSource(id, {
      rawText: text,
      fileName: file.name,
      delimiterOverride: null,
      mapping: mappingForText(text),
    });
    notify(`已读取文件「${file.name}」（${encoding === 'gbk' ? 'GBK' : 'UTF-8'} 解码，${(file.size / 1024).toFixed(1)} KB）`, 'success');
  }, [state.sources, notify, updateSource]);

  const changeEncoding = useCallback((id: SourceId, encoding: 'utf-8' | 'gbk') => {
    const buffer = buffers[id];
    if (buffer) {
      updateSource(id, { encoding, rawText: decodeBuffer(buffer, encoding) });
      notify(`已按 ${encoding === 'gbk' ? 'GBK' : 'UTF-8'} 重新解码「${state.sources[id].fileName ?? '原稿'}」`);
    } else {
      updateSource(id, { encoding });
    }
  }, [buffers, state.sources, notify, updateSource]);

  const pasteText = useCallback((id: SourceId, text: string) => {
    setBuffers((b) => ({ ...b, [id]: null }));
    updateSource(id, {
      rawText: text,
      fileName: '粘贴内容（未保存为文件）',
      delimiterOverride: null,
      mapping: mappingForText(text),
    });
    notify(`已载入粘贴内容 ${text.length} 个字符`, 'success');
  }, [notify, updateSource]);

  const clearSource = useCallback((id: SourceId) => {
    setBuffers((b) => ({ ...b, [id]: null }));
    updateSource(id, createSourceConfig(id));
    notify(`已清空稿 ${id} 的原稿与对应`, 'info');
  }, [notify, updateSource]);

  const setDelimiterOverride = useCallback((id: SourceId, delimiter: string | null) => {
    updateSource(id, { delimiterOverride: delimiter });
    if (delimiter !== null) {
      const label = delimiter === '\t' ? 'Tab' : delimiter;
      notify(`分隔符已手动改为「${label}」；原稿文本未改动，解析结果已重算`, 'warn');
    }
  }, [notify, updateSource]);

  const setMappingRole = useCallback((id: SourceId, role: RoleKey, index: number | null) => {
    setState((prev) => {
      const mapping = { ...prev.sources[id].mapping, [role]: index };
      const next: PersistedShape = {
        ...prev,
        sources: { ...prev.sources, [id]: { ...prev.sources[id], mapping } },
      };
      persist(next);
      return next;
    });
  }, [persist]);

  const applyMapping = useCallback((id: SourceId, mapping: RoleMapping) => {
    updateSource(id, { mapping });
    notify(`稿 ${id} 的列对应已更新`, 'success');
  }, [notify, updateSource]);

  const applyMappingByName = useCallback((targetId: SourceId, fromId: SourceId) => {
    const from = state.sources[fromId];
    const target = state.sources[targetId];
    const fromGuess = guessDelimiter(from.rawText);
    const fromParsed = parseCSV(from.rawText, from.delimiterOverride ?? fromGuess.delimiter);
    const targetGuess = guessDelimiter(target.rawText);
    const targetParsed = parseCSV(target.rawText, target.delimiterOverride ?? targetGuess.delimiter);
    const mapping = mappingByHeaderName(from.mapping, headerFields(fromParsed), headerFields(targetParsed));
    updateSource(targetId, { mapping });
    notify(`已按列名把稿 ${fromId} 的对应重新落到稿 ${targetId}`, 'success');
  }, [state.sources, notify, updateSource]);

  const setDateMode = useCallback((id: SourceId, mode: DateMode) => {
    updateSource(id, { dateMode: mode });
  }, [updateSource]);

  const setReadingMode = useCallback((id: SourceId, mode: ReadingMode) => {
    updateSource(id, { readingMode: mode });
  }, [updateSource]);

  const decide = useCallback((groupId: string, entryId: string) => {
    const prevDecision = state.decisions[groupId] ?? null;
    if (prevDecision === entryId) return;
    const next: PersistedShape = {
      ...state,
      decisions: { ...state.decisions, [groupId]: entryId },
      history: [...state.history, { groupId, prev: prevDecision }].slice(-100),
    };
    setState(next);
    persist(next);
  }, [state, persist]);

  const undoGroup = useCallback((groupId: string) => {
    if (!(groupId in state.decisions)) return;
    const snapshot: DecisionSnapshot = { groupId, prev: state.decisions[groupId] ?? null };
    const decisions = { ...state.decisions };
    delete decisions[groupId];
    const next: PersistedShape = {
      ...state,
      decisions,
      history: [...state.history, snapshot].slice(-100),
    };
    setState(next);
    persist(next);
    notify('已撤销该组选择：两边行的来源与收入状态一起还原', 'info');
  }, [state, persist, notify]);

  const undoLast = useCallback(() => {
    const snapshot = state.history[state.history.length - 1];
    if (!snapshot) return;
    const decisions = { ...state.decisions };
    if (snapshot.prev === null) delete decisions[snapshot.groupId];
    else decisions[snapshot.groupId] = snapshot.prev;
    const next: PersistedShape = { ...state, decisions, history: state.history.slice(0, -1) };
    setState(next);
    persist(next);
    notify('已撤销上一步冲突决定，行来源一并还原', 'info');
  }, [state, persist, notify]);

  const resolveAll = useCallback((keep: SourceId) => {
    // 用当前解析结果计算冲突组（与渲染期 buildMerge 同构）
    const bundlesNow: SourceBundle[] = SOURCE_IDS.map((id) => {
      const s = state.sources[id];
      const guess = guessDelimiter(s.rawText);
      return {
        source: s,
        parsed: s.rawText ? parseCSV(s.rawText, s.delimiterOverride ?? guess.delimiter) : null,
        guessedDelimiter: guess.delimiter,
      };
    });
    const assessmentsNow = {
      A: assessSource(bundlesNow[0]!),
      B: assessSource(bundlesNow[1]!),
    } as Record<SourceId, RowAssessment[]>;
    const mergeNow = buildMerge(bundlesNow, assessmentsNow, state.decisions);
    const decisions = { ...state.decisions };
    const history = [...state.history];
    for (const g of mergeNow.conflicts) {
      const chosen = g.entries.find((e) => e.sourceId === keep) ?? g.entries[0];
      if (!chosen) continue;
      history.push({ groupId: g.groupId, prev: decisions[g.groupId] ?? null });
      decisions[g.groupId] = chosen.id;
    }
    const next: PersistedShape = { ...state, decisions, history: history.slice(-100) };
    setState(next);
    persist(next);
    notify(`已把全部冲突组暂按「保留稿 ${keep}」处理，可逐组撤销`, 'success');
  }, [state, persist, notify]);

  const resetDecisions = useCallback(() => {
    const next: PersistedShape = { ...state, decisions: {}, history: [] };
    setState(next);
    persist(next);
    notify('已清空全部冲突决定，所有冲突组回到待决定', 'info');
  }, [state, persist, notify]);

  const locateRecord = useCallback((sourceId: SourceId, recordIndex: number) => {
    locateNonce.current += 1;
    setLocateReq({ sourceId, recordIndex, nonce: locateNonce.current });
    setState((prev) => {
      const next = { ...prev, step: 0, activeSource: sourceId };
      persist(next);
      return next;
    });
  }, [persist]);

  const resetAll = useCallback(() => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setBuffers({ A: null, B: null });
    setLocateReq(null);
    setState(freshState());
    notify('工作台已重置：原稿、对应、读法与冲突决定全部清空', 'warn');
  }, [notify]);

  /* ---------- 派生模型 ---------- */
  const guesses = useMemo(() => {
    const out = {} as Record<SourceId, DelimiterGuess | null>;
    for (const id of SOURCE_IDS) {
      const text = state.sources[id].rawText;
      out[id] = text ? guessDelimiter(text) : null;
    }
    return out;
  }, [state.sources]);

  const parsed = useMemo(() => {
    const out = {} as Record<SourceId, CsvParseResult | null>;
    for (const id of SOURCE_IDS) {
      const s = state.sources[id];
      const guess = guesses[id];
      if (!s.rawText || !guess) {
        out[id] = null;
        continue;
      }
      out[id] = parseCSV(s.rawText, s.delimiterOverride ?? guess.delimiter);
    }
    return out;
  }, [state.sources, guesses]);

  const bundles = useMemo<SourceBundle[]>(
    () =>
      SOURCE_IDS.map((id) => ({
        source: state.sources[id],
        parsed: parsed[id],
        guessedDelimiter: guesses[id]?.delimiter ?? ',',
      })),
    [state.sources, parsed, guesses],
  );

  const assessments = useMemo<Record<SourceId, RowAssessment[]>>(
    () => ({ A: assessSource(bundles[0]!), B: assessSource(bundles[1]!) }),
    [bundles],
  );

  const merge = useMemo(() => buildMerge(bundles, assessments, state.decisions), [bundles, assessments, state.decisions]);
  const acceptedCsv = useMemo(() => buildAcceptedCsv(merge), [merge]);
  const excludedCsv = useMemo(() => buildExcludedCsv(merge), [merge]);
  const selfCheck = useMemo(() => selfCheckExport(acceptedCsv, bundles), [acceptedCsv, bundles]);

  const api: WorkspaceApi = {
    ...state,
    parsed,
    guesses,
    assessments,
    bundles,
    merge,
    acceptedCsv,
    excludedCsv,
    selfCheck,
    buffers,
    locateReq,
    toast,
    goStep,
    setActiveSource,
    loadBuiltin,
    loadFile,
    changeEncoding,
    pasteText,
    clearSource,
    setDelimiterOverride,
    setMappingRole,
    applyMapping,
    applyMappingByName,
    setDateMode,
    setReadingMode,
    decide,
    undoGroup,
    undoLast,
    resolveAll,
    resetDecisions,
    locateRecord,
    notify,
    resetAll,
  };

  return <WorkspaceContext.Provider value={api}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceApi {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used within WorkspaceProvider');
  return ctx;
}
