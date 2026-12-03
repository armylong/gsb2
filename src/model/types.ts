// 短编号规则的类型定义
//
// 完整编号形如：  F 27 .19 .3 /2
//   字母类目 F   —— 一个大写字母，按字母序
//   整数区   27  —— 整数，按数值比（不是逐字符，所以 F 99 在 F 100 之前）
//   逐位细分 .19 .3 —— 可有多段，每段都是整数；逐段按数值比较；缺位视为最小
//   册号     /2  —— 可缺省；缺省（没写册号）排在所有明确册号之前，与“第1册”不是一回事

export type SegmentKind = 'class' | 'area' | 'sub' | 'volume';

/** 完整编号（已经解析好的） */
export interface CallNumber {
  /** 字母类目，单个大写字母 */
  cls: string;
  /** 整数区 */
  area: number;
  /** 逐位细分号，按出现顺序 */
  subs: number[];
  /** 册号；null 表示标签上根本没写册号（缺省），区别于明确写 /1 */
  volume: number | null;
}

/** 看不清时允许只填一部分：null 的段表示“看不清 / 任意” */
export interface PartialCallNumber {
  cls: string | null;
  /** 整数区：完整数字或带 * 的前缀，如 "27" / "2*" / "*" */
  area: string | null;
  /** 每段细分：完整数字、带 * 前缀，或 null 表示整段看不清 */
  subs: (string | null)[];
  /** 册号；null 还要区分“没填（任意）”和“标签上明确没写册号” */
  volume: number | null;
  /** true 表示标签明确没有册号段；false 表示册号位留空、看不清 */
  volumeAbsent: boolean;
}

export interface Book {
  /** 稳定身份：切样例时同号书也靠它区分，不能拿编号当身份 */
  id: string;
  title: string;
  call: CallNumber;
}

export interface Split {
  id: string;
  /** 上层 id */
  upperLayerId: string;
  /** 下层 id */
  lowerLayerId: string;
  /** 分界编号：<= 此编号归上层，> 此编号归下层 */
  at: CallNumber;
}

export interface Layer {
  id: string;
  name: string;
}

export interface ShelfSample {
  id: string;
  name: string;
  description: string;
  layers: Layer[];
  /** 从上到下相邻两层之间的分界，长度 = 层数 - 1 */
  splits: Split[];
  /** 全部藏书 */
  books: Book[];
  /** 每层物理摆放（书 id 的顺序，即从左到右实际看到的顺序） */
  placement: Record<string, string[]>;
  /** 待归位标签（含完整/部分编号） */
  pending: PendingLabel[];
}

export interface PendingLabel {
  id: string;
  label: string;
  /** 已解析的完整编号；null 表示这是一张部分/看不清的标签 */
  partial: PartialCallNumber | null;
  full: CallNumber | null;
  note?: string;
}

export type SegmentName = '字母类目' | '整数区' | '细分号' | '册号';

export const SEGMENT_NAME: Record<SegmentKind, SegmentName> = {
  class: '字母类目',
  area: '整数区',
  sub: '细分号',
  volume: '册号',
};
