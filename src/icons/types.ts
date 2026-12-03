/**
 * 图标系统三层模型的类型定义
 *
 * Part（图形部件）：纯 path 数据，可被任意套装/图标复用
 * Icon（图标定义）：若干 layer 的组合，layer 引用 part，声明填充、镂空 mask、渐变
 * Instance（实例）：某套图标的一次具体使用，携带独立 id 命名空间与配色覆盖
 */

export type Theme = 'light' | 'dark';
export type SetId = 'aurora' | 'meridian';

/** 套装调色板中的颜色角色，每个角色在浅色/深色区各有一个默认色 */
export type ColorRole = 'primary' | 'secondary' | 'muted';

/** 图形部件：一个 24×24 视图盒中的纯 path，不含任何颜色与 id */
export interface PartDef {
  id: string;
  setId: SetId | 'shared';
  d: string;
  /** 部件语义说明，供依赖面板展示 */
  note: string;
}

/** 渐变的两个停靠色都指向套装调色板角色，保证主题切换时一起变 */
export interface GradientDef {
  id: string;
  fromRole: ColorRole;
  toRole: ColorRole;
  /** 线性渐变方向角（度），0 = 从下到上，90 = 从左到右 */
  angle: number;
}

/** layer 的填充来源：实色角色 / 渐变 / 实例覆盖 */
export type FillRef =
  | { kind: 'role'; role: ColorRole }
  | { kind: 'gradient'; gradientId: string };

export interface IconLayer {
  /** layer id 在单个图标内唯一，覆盖配色时以它为键 */
  id: string;
  /** 引用的部件 id，解析时去 partRegistry 查 */
  partId: string;
  fill: FillRef;
  /** 为 true 时该 layer 以白色蒙版出现（镂空），不参与填充 */
  cutout?: boolean;
  note: string;
}

export interface IconDef {
  /** 图标内部名；两套套装允许重名但形状不同 */
  name: string;
  setId: SetId;
  label: string;
  /** 绘制顺序：先画的 layer 在下；cutout layer 会生成 mask 作用于同组填充 layer */
  layers: IconLayer[];
  /** 该图标用到的渐变声明（实际 id 渲染时按实例命名空间重写） */
  gradients: GradientDef[];
  /** 哪些 layer 是镂空，集中声明便于依赖清单汇总 */
  cutoutLayerIds: string[];
  note: string;
}

/** 调色板：角色 × 主题 -> 十六进制颜色 */
export type Palette = Record<ColorRole, Record<Theme, string>>;

export interface IconSet {
  id: SetId;
  label: string;
  description: string;
  palette: Palette;
  icons: IconDef[];
}

/** 实例级配色覆盖：layer id -> 固定十六进制颜色（不随主题变化） */
export type ColorOverrides = Record<string, string>;

/** 校样页上一个可编辑的图标实例 */
export interface IconInstance {
  uid: string;
  setId: SetId;
  iconName: string;
  size: number;
  overrides: ColorOverrides;
}

/** 单个 layer 解析后的最终渲染信息，组件、依赖面板、导出共用 */
export interface ResolvedLayer {
  layerId: string;
  partId: string;
  d: string | null;
  cutout: boolean;
  /** 最终生效的十六进制颜色；cutout layer 为 null */
  color: string | null;
  /** 颜色来源说明，供依赖面板与复检报告使用 */
  source: 'override' | 'role' | 'gradient' | 'cutout';
  sourceDetail: string;
  note: string;
}

export interface ResolvedGradient {
  defId: string;
  x1: string;
  y1: string;
  x2: string;
  y2: string;
  stops: { offset: string; color: string; role: ColorRole }[];
}

export interface ResolvedIcon {
  setId: SetId;
  iconName: string;
  label: string;
  layers: ResolvedLayer[];
  gradients: ResolvedGradient[];
  cutoutLayerIds: string[];
  /** 缺失的部件 id 列表（模拟缺料时非空） */
  missingPartIds: string[];
}

/** 依赖面板需要的清单 */
export interface IconManifest {
  setId: SetId;
  iconName: string;
  label: string;
  partDependencies: { partId: string; layerId: string; found: boolean; note: string }[];
  colorDependencies: {
    layerId: string;
    effectiveColor: string | null;
    source: ResolvedLayer['source'];
    sourceDetail: string;
  }[];
  gradients: { id: string; fromRole: ColorRole; toRole: ColorRole; angle: number }[];
  cutouts: string[];
  missingPartIds: string[];
}
