/** 矩阵键位、元件与事件的核心类型定义（纯数据，无 DOM 依赖） */

/**
 * 每个键位上的保护元件：
 * - none       普通开关，双向导通
 * - diode-r2c  二极管，允许电流 行 -> 列（常见的阴极接列、阳极接行装法）
 * - diode-c2r  二极管，允许电流 列 -> 行（装反了的方向）
 */
export type ComponentType = 'none' | 'diode-r2c' | 'diode-c2r';

export interface KeyComponent {
  /** 全局默认元件 */
  global: ComponentType;
  /** 单键覆盖：keyId -> 该键实际安装的元件 */
  overrides: Record<string, ComponentType>;
}

export type EventType = 'down' | 'up';

export interface KeyEvent {
  /** 序号，等于在序列中的下标，用于定位 */
  seq: number;
  keyId: string;
  type: EventType;
}

export interface MatrixDims {
  rows: number;
  cols: number;
}

export interface MatrixConfig {
  dims: MatrixDims;
  /** 键帽文案，按行优先排列 */
  labels: string[];
  components: KeyComponent;
}

/** 导入/导出文件格式 */
export interface ExportPayload {
  app: 'keyboard-matrix-sim';
  version: 1;
  dims: MatrixDims;
  labels: string[];
  globalComponent: ComponentType;
  overrides: Record<string, ComponentType>;
  events: { keyId: string; type: EventType }[];
}

export interface ImportResult {
  ok: boolean;
  errors: string[];
  config?: MatrixConfig;
  events?: KeyEvent[];
}

/** 生成键位 id，例如第 2 行第 3 列 -> "r2c3" */
export function keyId(r: number, c: number): string {
  return `r${r}c${c}`;
}

export function parseKeyId(id: string): { r: number; c: number } | null {
  const m = /^r(\d+)c(\d+)$/.exec(id);
  if (!m) return null;
  return { r: Number(m[1]), c: Number(m[2]) };
}

export function isValidKey(id: string, dims: MatrixDims): boolean {
  const p = parseKeyId(id);
  return !!p && p.r >= 0 && p.r < dims.rows && p.c >= 0 && p.c < dims.cols;
}

export function keyComponentType(components: KeyComponent, id: string): ComponentType {
  return components.overrides[id] ?? components.global;
}

/** 二极管方向是否允许 from->to 的电流，from/to 为节点名 */
export function edgeConducts(type: ComponentType, fromRow: boolean): boolean {
  if (type === 'none') return true;
  if (type === 'diode-r2c') return fromRow; // 行节点 -> 列节点
  return !fromRow; // diode-c2r：列节点 -> 行节点
}
