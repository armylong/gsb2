import type { RangeScale, RangeValues, ThumbKey } from './logic';

export interface RangeSliderProps {
  /** 量程与步长；父表单可以随时修改，组件会就近量化并通过 onScaleAdjust 说明去向 */
  scale: RangeScale;
  /** 当前范围（受控值，真实数值） */
  value: RangeValues;
  /** 范围变化回调；拖动过程中实时触发，便于父表单联动过滤 */
  onChange: (next: RangeValues) => void;
  /** 拖动/输入结束时触发（pointerup、键盘、数字框确认），适合提交查询等重操作 */
  onCommit?: (next: RangeValues) => void;
  /** 两个手柄之间至少相隔几个刻度；0 表示允许重合到同一位置 */
  minGap?: number;
  /** 低手柄的可读名字（同时用于 aria-label） */
  lowLabel?: string;
  /** 高手柄的可读名字 */
  highLabel?: string;
  /** 禁用整个组件 */
  disabled?: boolean;
  /** 右对齐布局：镜像轨道与手柄方向，键盘/指针/读出仍然自洽 */
  dir?: 'ltr' | 'rtl';
  /** 每页大步进的刻度数（PageUp/PageDown），默认 10 */
  pageStep?: number;
  /** 父表单修改 scale 后，说明旧范围被调整到哪里 */
  onScaleAdjust?: (message: string, next: RangeValues) => void;
  /** 外层容器额外类名 */
  className?: string;
  /** 可选的刻度标注（如 ['冷', '热']），只影响轨道下方的提示 */
  tickMarks?: ReadonlyArray<number>;
  /** 用于在同页放置多个实例时区分 id（内部 htmlFor / aria 关联） */
  id?: string;
}

export interface NumberInputProps {
  thumb: ThumbKey;
  label: string;
  scale: RangeScale;
  /** 正式提交的值（刻度上的值） */
  committedValue: number;
  disabled: boolean;
  inputId: string;
  onCommitValue: (thumb: ThumbKey, value: number) => void;
}
