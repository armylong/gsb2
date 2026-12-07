import {
  PRESETS,
  clampParams,
  clampTime,
  chooseSampleCount,
  defaultStateFor,
  isNum,
  type AlignMode,
  type ExerciseState,
  type FrozenRef,
} from "./transit.ts";

export type ThemeMode = "auto" | "light" | "dark";

export interface PersistedState {
  version: 1;
  selected: string;
  exercises: Record<string, ExerciseState>;
  theme: ThemeMode;
}

const STORAGE_KEY = "transit-jiaoxing-lab.v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRef(
  value: unknown,
  fallbackParams: ExerciseState["params"],
): FrozenRef | null {
  if (!isRecord(value)) return null;
  const p = isRecord(value.params) ? value.params : {};
  const params = clampParams(
    {
      r: typeof p.r === "number" ? p.r : undefined,
      b: typeof p.b === "number" ? p.b : undefined,
      v: typeof p.v === "number" ? p.v : undefined,
      t0: typeof p.t0 === "number" ? p.t0 : undefined,
    },
    fallbackParams,
  );
  const n = isNum(value.n, 2, 600) ? Math.round(value.n) : 80;
  const origin =
    typeof value.origin === "string" && value.origin.trim()
      ? value.origin.slice(0, 80)
      : "冻结的参照";
  return { params, n, origin };
}

function parseExercise(value: unknown, presetId: string): ExerciseState {
  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0];
  const fallback = defaultStateFor(preset);
  if (!isRecord(value)) return fallback;

  const p = isRecord(value.params) ? value.params : {};
  const params = clampParams(
    {
      r: typeof p.r === "number" ? p.r : undefined,
      b: typeof p.b === "number" ? p.b : undefined,
      v: typeof p.v === "number" ? p.v : undefined,
      t0: typeof p.t0 === "number" ? p.t0 : undefined,
    },
    preset.params,
  );

  const n = isNum(value.n, 2, 400) ? chooseSampleCount(Math.round(value.n)) : preset.n;
  const align: AlignMode = value.align === "midpoint" ? "midpoint" : "time";
  const ref = parseRef(value.ref, preset.params);
  const t = isNum(value.t, -3, 3) ? clampTime(value.t) : params.t0;

  return { params, n, ref, align, t };
}

export function buildDefaultState(): PersistedState {
  const exercises: Record<string, ExerciseState> = {};
  for (const preset of PRESETS) {
    const state = defaultStateFor(preset);
    if (preset.id === "coarse") {
      // 首次打开时就能看到“粗采样 vs 同一几何的加密参照”的对照。
      state.ref = {
        params: { ...preset.params },
        n: 240,
        origin: "同一几何条件的加密采样（预置参照）",
      };
      state.align = "midpoint";
    } else if (preset.id === "grazing-coarse") {
      state.ref = {
        params: { ...preset.params },
        n: 120,
        origin: "同一几何条件的加密采样（预置参照）",
      };
      state.align = "midpoint";
    }
    exercises[preset.id] = state;
  }
  return { version: 1, selected: PRESETS[0].id, exercises, theme: "auto" };
}

export function loadState(): PersistedState {
  const defaults = buildDefaultState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return defaults;

    const exercises: Record<string, ExerciseState> = {};
    const stored = isRecord(parsed.exercises) ? parsed.exercises : {};
    for (const preset of PRESETS) {
      exercises[preset.id] = parseExercise(stored[preset.id], preset.id);
    }
    const selected =
      typeof parsed.selected === "string" &&
      PRESETS.some((p) => p.id === parsed.selected)
        ? parsed.selected
        : defaults.selected;
    const theme: ThemeMode =
      parsed.theme === "light" || parsed.theme === "dark" ? parsed.theme : "auto";
    return { version: 1, selected, exercises, theme };
  } catch {
    return defaults;
  }
}

export function saveState(state: PersistedState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存储被禁用时页面照常工作，只是不跨刷新保留。
  }
}

export function clearSavedState(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
