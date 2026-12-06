// 李萨如实验台的核心数据类型。所有信号都是本地生成的练习正弦信号。

/** 单路正弦通道参数：u(t) = offset + amplitude * sin(2π frequency t + phaseDeg) */
export interface ChannelParams {
  /** 振幅 A，单位 V，非负；为 0 时该路退化为直流 */
  amplitude: number
  /** 初始相位 φ，单位度（t = 0 时的相位），允许任意实数，展示时归一化 */
  phaseDeg: number
  /** 直流偏移 DC，单位 V */
  offset: number
  /** 频率 f，单位 Hz，必须为正 */
  frequency: number
}

export interface LabParams {
  ch1: ChannelParams
  ch2: ChannelParams
}

/** 采样配置：dt 为采样间距（秒），windowSec 为期望显示时长（秒） */
export interface SamplingConfig {
  dt: number
  windowSec: number
}

export type ScaleMode = 'auto' | 'locked'

/** 一条坐标轴的刻度范围；locked 时使用 min/max，且数据超出范围只裁剪不贴边 */
export interface ScaleRange {
  mode: ScaleMode
  min: number
  max: number
}

export interface ScalesState {
  /** 时间波形图的纵轴（两路电压共用） */
  timeY: ScaleRange
  /** XY 图横轴 = 通道 1 电压 */
  xyX: ScaleRange
  /** XY 图纵轴 = 通道 2 电压 */
  xyY: ScaleRange
  /** XY 图是否使用等比例坐标（1 V 在两轴上像素长度相同，椭圆不失真） */
  equalAspect: boolean
  /** 是否绘制椭圆中心与截距几何辅助线 */
  geometry: boolean
  /** 是否绘制理想连续曲线（与采样折线对照） */
  showIdeal: boolean
  /** 是否绘制理想峰 / 样点峰 / 漏峰标记 */
  markers: boolean
}

/** 一组保存下来的参照参数（虚线叠加在两张图上） */
export interface RefSnapshot {
  id: string
  name: string
  createdAt: number
  params: LabParams
  visible: boolean
}

/** 当前探针落在的样点行 */
export interface ProbeState {
  /** 样点下标 0..count-1 */
  index: number
}
