import { useMemo, useReducer } from 'react';
import { buildTimeline, currentScanSeq } from '../model/timeline.ts';
import type { TimelineData } from '../model/timeline.ts';
import { fullScan, summarize, verdictOf } from '../model/matrix.ts';
import type { ScanSummary, KeyVerdict } from '../model/matrix.ts';
import type { ComponentType, KeyEvent, MatrixConfig } from '../model/types.ts';
import { keyComponentType, keyId } from '../model/types.ts';
import { PRESETS } from '../model/presets.ts';
import type { Preset } from '../model/presets.ts';

export interface Snapshot {
  label: string;
  components: MatrixConfig['components'];
  events: KeyEvent[];
}

export interface AppState {
  config: MatrixConfig;
  events: KeyEvent[];
  /** 当前时间轴微步骤位置（entry + 扫描格） */
  entryIndex: number;
  cellCursor: number;
  playing: boolean;
  speed: number;
  /** 接线图上选中用于追路径的键 */
  selectedKey: string | null;
  snapshots: (Snapshot | null)[];
  importErrors: string[] | null;
}

type Action =
  | { type: 'toggle-key'; keyIdValue: string }
  | { type: 'undo-event' }
  | { type: 'clear-events' }
  | { type: 'load-preset'; preset: Preset }
  | { type: 'set-global'; component: ComponentType }
  | { type: 'set-key-component'; keyIdValue: string; component: ComponentType }
  | { type: 'reset-overrides' }
  | { type: 'set-entry'; entryIndex: number; cellCursor: number }
  | { type: 'set-playing'; playing: boolean }
  | { type: 'set-speed'; speed: number }
  | { type: 'select-key'; keyIdValue: string | null }
  | { type: 'save-snapshot'; slot: number; label: string }
  | { type: 'clear-snapshot'; slot: number }
  | { type: 'import'; config: MatrixConfig; events: KeyEvent[]; errors: string[] }
  | { type: 'dismiss-errors' };

function appendToggle(events: KeyEvent[], id: string): KeyEvent[] {
  const last = [...events].reverse().find((e) => e.keyId === id);
  const nextType = !last || last.type === 'up' ? 'down' : 'up';
  return [...events, { seq: events.length, keyId: id, type: nextType }];
}

function initialState(): AppState {
  const preset = PRESETS[1]; // 默认进入 ghost 摆法，方便直接看到现象
  return {
    config: preset.config,
    events: preset.events.map((e) => ({ ...e })),
    entryIndex: 0,
    cellCursor: -1,
    playing: false,
    speed: 2,
    selectedKey: keyId(1, 0),
    snapshots: [null, null],
    importErrors: null,
  };
}

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'toggle-key': {
      const events = appendToggle(state.events, action.keyIdValue);
      return { ...state, events, entryIndex: 0, cellCursor: -1, playing: false };
    }
    case 'undo-event': {
      const events = state.events.slice(0, -1);
      return { ...state, events, entryIndex: 0, cellCursor: -1, playing: false };
    }
    case 'clear-events':
      return { ...state, events: [], entryIndex: 0, cellCursor: -1, playing: false };
    case 'load-preset':
      return {
        ...state,
        config: action.preset.config,
        events: action.preset.events.map((e) => ({ ...e })),
        entryIndex: 0,
        cellCursor: -1,
        playing: false,
        importErrors: null,
        selectedKey: null,
      };
    case 'set-global':
      return {
        ...state,
        config: {
          ...state.config,
          components: { ...state.config.components, global: action.component },
        },
      };
    case 'set-key-component': {
      const overrides = { ...state.config.components.overrides };
      // 与全局一致 = 取消单键覆盖；否则记录该键自己的元件方向
      if (action.component === state.config.components.global) {
        delete overrides[action.keyIdValue];
      } else {
        overrides[action.keyIdValue] = action.component;
      }
      return {
        ...state,
        config: { ...state.config, components: { ...state.config.components, overrides } },
      };
    }
    case 'reset-overrides':
      return {
        ...state,
        config: { ...state.config, components: { ...state.config.components, overrides: {} } },
      };
    case 'set-entry':
      return { ...state, entryIndex: action.entryIndex, cellCursor: action.cellCursor };
    case 'set-playing':
      return { ...state, playing: action.playing };
    case 'set-speed':
      return { ...state, speed: action.speed };
    case 'select-key':
      return { ...state, selectedKey: action.keyIdValue };
    case 'save-snapshot': {
      const snapshots = [...state.snapshots];
      snapshots[action.slot] = {
        label: action.label,
        components: state.config.components,
        events: state.events.map((e) => ({ ...e })),
      };
      return { ...state, snapshots };
    }
    case 'clear-snapshot': {
      const snapshots = [...state.snapshots];
      snapshots[action.slot] = null;
      return { ...state, snapshots };
    }
    case 'import':
      return {
        ...state,
        config: action.config,
        events: action.events,
        entryIndex: 0,
        cellCursor: -1,
        playing: false,
        selectedKey: null,
        importErrors: action.errors.length ? action.errors : null,
      };
    case 'dismiss-errors':
      return { ...state, importErrors: null };
    default:
      return state;
  }
}

export interface KeyView {
  r: number;
  c: number;
  id: string;
  label: string;
  pressed: boolean;
  read: boolean;
  verdict: KeyVerdict;
  /** 逐格扫描时，该键是否已经被本遍扫描覆盖 */
  scanned: boolean;
  component: ComponentType;
  overridden: boolean;
}

export interface TimelineView {
  timeline: TimelineData;
  entryIndex: number;
  cellCursor: number;
  scanSeq: number;
  activeCell: { r: number; c: number } | null;
  keys: KeyView[];
  summary: ScanSummary;
  /** 当前视图实际采用的读数集合（逐格模式为截至当前格的部分读数） */
  readSet: Set<string>;
  totalCells: number;
}

export function useAppState() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);

  const timeline = useMemo(
    () => buildTimeline(state.config.dims, state.config.components, state.events),
    [state.config, state.events],
  );

  const view = useMemo<TimelineView>(() => {
    const dims = state.config.dims;
    const totalCells = dims.rows * dims.cols;
    const entry = timeline.entries[state.entryIndex] ?? timeline.entries[0];
    const scanSeq = currentScanSeq(state.entryIndex);

    let activeCell: { r: number; c: number } | null = null;
    let readSet = entry.lastRead;
    let scannedKeys: Set<string> | null = null;
    // 事件步上"刚按下还没轮到下一遍扫描"的键，不能按旧读数误判成漏读
    const pendingNextScan = entry.kind === 'event';
    if (entry.kind === 'scan' && state.cellCursor >= 0 && state.cellCursor < totalCells) {
      const r = Math.floor(state.cellCursor / dims.cols);
      const c = state.cellCursor % dims.cols;
      activeCell = { r, c };
      // 格点视图：只显示本遍扫描推进到当前格为止已经读到的键
      const currentScan = fullScan(dims, state.config.components, entry.pressed);
      const covered = currentScan.cells.slice(0, state.cellCursor + 1);
      readSet = new Set(covered.filter((cell) => cell.read).map((cell) => cell.keyId));
      scannedKeys = new Set(covered.map((cell) => cell.keyId));
    }

    const keys: KeyView[] = [];
    for (let r = 0; r < dims.rows; r++) {
      for (let c = 0; c < dims.cols; c++) {
        const id = keyId(r, c);
        const pressed = entry.pressed.has(id);
        const read = readSet.has(id);
        const covered = scannedKeys ? scannedKeys.has(id) : true;
        const awaitingScan = pendingNextScan && pressed && !read;
        keys.push({
          r,
          c,
          id,
          label: state.config.labels[r * dims.cols + c] ?? id,
          pressed,
          read,
          // 还没扫到（含事件步刚按下）的键不参与正常/多读/漏读定性，避免误报
          verdict: covered && !awaitingScan ? verdictOf(pressed, read) : 'idle',
          scanned: covered && !awaitingScan,
          component: keyComponentType(state.config.components, id),
          overridden: id in state.config.components.overrides,
        });
      }
    }

    // 事件步的统计只反映"已被最近一遍扫描确认"的键，待下一遍扫描的按下键不计漏读
    let effectivePressed = entry.pressed;
    if (pendingNextScan) {
      const prev = timeline.entries[state.entryIndex - 1];
      effectivePressed = new Set([...entry.pressed].filter((id) => prev?.pressed.has(id)));
    }

    return {
      timeline,
      entryIndex: state.entryIndex,
      cellCursor: state.cellCursor,
      scanSeq,
      activeCell,
      keys,
      summary: summarize(effectivePressed, readSet),
      readSet,
      totalCells,
    };
  }, [state, timeline]);

  return { state, dispatch, view };
}
