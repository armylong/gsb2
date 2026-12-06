/**
 * 全局校样状态：练习/城市/日期/时刻/板与针/偏移/旧板对比开关。
 * 用组合式函数 + reactive 单例管理，所有几何派生量在组件内 computed。
 */
import { computed, reactive, ref } from 'vue';
import { CITIES, DATES, EXERCISES, type ExerciseId } from './presets';
import { dayOfYear, parseIsoDate } from './time';
import { daylight, solarDeclination } from './astronomy';
import type { GnomonKind } from './geometry';

export type ViewMode = 'single' | 'track';

interface DialState {
  exerciseId: ExerciseId;
  lat: number;
  dateIso: string;
  gnomonKind: GnomonKind;
  gnomonLength: number;
  boardSize: number;
  /** 板上 N 标记相对真北顺时针偏角（度） */
  boardRotation: number;
  /** 钟面 = 太阳时 + 偏移（分钟） */
  offsetMinutes: number;
  /** 单时刻视图下的钟面分钟数 */
  clockMinute: number;
  viewMode: ViewMode;
  /** 轨迹采样步长（分钟） */
  trackStep: number;
  /** 是否叠加旧板刻线对比 */
  showLegacy: boolean;
  legacyLat: number;
  legacyRotation: number;
  /** 屏幕显示缩放（不影响打印物理尺寸） */
  screenScale: number;
}

const state = reactive<DialState>({
  exerciseId: 'polar-basic',
  lat: 39.9,
  dateIso: '2026-03-21',
  gnomonKind: 'polar',
  gnomonLength: 60,
  boardSize: 200,
  boardRotation: 0,
  offsetMinutes: 15,
  clockMinute: 12 * 60,
  viewMode: 'single',
  trackStep: 30,
  showLegacy: false,
  legacyLat: 39.9,
  legacyRotation: 0,
  screenScale: 1.6,
});

const initialized = ref(false);

export function useDialStore() {
  if (!initialized.value) {
    applyExercise(initFromUrl() ?? 'polar-basic');
    initialized.value = true;
  }

  const decl = computed(() => solarDeclination(dayOfYear(parseIsoDate(state.dateIso))));
  const daylightInfo = computed(() => daylight(state.lat, decl.value));
  const city = computed(() => CITIES.find((c) => Math.abs(c.lat - state.lat) < 0.01) ?? null);
  const datePreset = computed(() => DATES.find((d) => d.iso === state.dateIso) ?? null);

  function applyExercise(id: ExerciseId) {
    const ex = EXERCISES.find((e) => e.id === id);
    if (!ex) return;
    state.exerciseId = id;
    const cityPreset = CITIES.find((c) => c.id === ex.cityId)!;
    state.lat = ex.latOverride ?? cityPreset.lat;
    state.dateIso = DATES.find((d) => d.id === ex.dateId)!.iso;
    state.gnomonKind = ex.gnomon;
    state.gnomonLength = ex.gnomonLength;
    state.boardSize = ex.boardSize;
    state.boardRotation = ex.boardRotation;
    state.offsetMinutes = ex.offsetMinutes;
    state.showLegacy = !!ex.legacy;
    state.legacyLat = ex.legacy?.oldLat ?? state.lat;
    state.legacyRotation = ex.legacy?.rotation ?? 0;
    state.clockMinute = 12 * 60 + state.offsetMinutes;
    state.viewMode = id === 'legacy-move' ? 'track' : 'single';
    if (typeof history !== 'undefined') {
      const url = new URL(location.href);
      url.searchParams.set('ex', id);
      history.replaceState(null, '', url);
    }
  }

  /** 从 URL ?ex= 读取初始练习 */
  function initFromUrl(): ExerciseId | null {
    if (typeof location === 'undefined') return null;
    const id = new URL(location.href).searchParams.get('ex') as ExerciseId | null;
    return id && EXERCISES.some((e) => e.id === id) ? id : null;
  }

  return {
    state,
    decl,
    daylightInfo,
    city,
    datePreset,
    applyExercise,
    initFromUrl,
  };
}
