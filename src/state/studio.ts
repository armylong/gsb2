import { buildLathe } from '../core/lathe';
import { exportOBJ } from '../core/obj';
import { PRESETS } from '../core/presets';
import type {
  LatheMeshData,
  LatheOptions,
  ProfilePoint,
} from '../core/types';
import { validateProfile, type ValidationResult } from '../core/validate';

export interface StudioState {
  points: ProfilePoint[];
  options: LatheOptions;
  validation: ValidationResult;
  mesh: LatheMeshData | null;
  selected: number | null;
  /** 每次真正重建网格时自增；坏剖面编辑不会改变它。 */
  meshVersion: number;
}

export type StateListener = (state: StudioState) => void;

/**
 * 应用状态中心。关键约束：
 * 校验失败时不调用 buildLathe，mesh 保留上一次有效结果；
 * 导出只读取当前 mesh，因此坏剖面绝不会混进 OBJ。
 */
export class StudioStore {
  private state: StudioState;
  private listeners = new Set<StateListener>();
  private lastValidPoints: ProfilePoint[];

  constructor() {
    const points = PRESETS[0].points.map((p) => ({ ...p }));
    const options: LatheOptions = { radialSegments: 48, sweepDegrees: 360 };
    const validation = validateProfile(points);
    this.lastValidPoints = points.map((p) => ({ ...p }));
    this.state = {
      points,
      options,
      validation,
      mesh: buildLathe(points, options),
      selected: null,
      meshVersion: 0,
    };
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  getState(): StudioState {
    return this.state;
  }

  private emit(): void {
    this.listeners.forEach((l) => l(this.state));
  }

  /** 真正重建网格并自增版本号（仅在剖面合法时调用）。 */
  private rebuild(points: ProfilePoint[], options: LatheOptions): void {
    this.state.mesh = buildLathe(points, options);
    this.state.meshVersion += 1;
  }

  /** 剖面变更：先校验，合法才重建网格，不合法保留旧网格。 */
  setPoints(points: ProfilePoint[]): void {
    const validation = validateProfile(points);
    this.state = { ...this.state, points, validation };
    if (validation.valid) {
      this.lastValidPoints = points.map((p) => ({ ...p }));
      this.rebuild(points, this.state.options);
    }
    // 选中点可能已被删除，做一次越界保护。
    if (this.state.selected !== null && this.state.selected >= points.length) {
      this.state.selected = null;
    }
    this.emit();
  }

  setRadialSegments(segments: number): void {
    const options = { ...this.state.options, radialSegments: segments };
    this.state = { ...this.state, options };
    if (this.state.validation.valid) {
      this.rebuild(this.lastValidPoints, options);
    }
    this.emit();
  }

  setSweep(degrees: number): void {
    const options = { ...this.state.options, sweepDegrees: degrees };
    this.state = { ...this.state, options };
    if (this.state.validation.valid) {
      this.rebuild(this.lastValidPoints, options);
    }
    this.emit();
  }

  setSelected(index: number | null): void {
    this.state = { ...this.state, selected: index };
    this.emit();
  }

  loadPreset(id: string): void {
    const preset = PRESETS.find((p) => p.id === id);
    if (!preset) return;
    const points = preset.points.map((p) => ({ ...p }));
    const validation = validateProfile(points);
    this.lastValidPoints = points;
    this.state = {
      ...this.state,
      points,
      validation,
      selected: null,
    };
    this.rebuild(points, this.state.options);
    this.emit();
  }

  /**
   * 导出当前（必然有效）的网格；无有效网格时返回 null，由 UI 禁用按钮兜底。
   * 返回同时携带上一次有效剖面：坏剖面期间三维标记也应停在有效形状上，
   * 而不是漂在冻结网格之外。
   */
  exportOBJ(): { text: string; vertices: number; faces: number } | null {
    if (!this.state.mesh || !this.state.validation.valid) return null;
    const text = exportOBJ(this.state.mesh, 'lathe-cup');
    return {
      text,
      vertices: this.state.mesh.vertexCount,
      faces: this.state.mesh.faceCount,
    };
  }

  getLastValidPoints(): ProfilePoint[] {
    return this.lastValidPoints.map((p) => ({ ...p }));
  }
}
