// 笔顺对照练字台 —— 核心类型定义

/** 格内坐标：约定写字格为 0..100 的正方形（格线外框 8..92，中线 50） */
export interface Point {
  x: number;
  y: number;
}

/** 笔道类型（用于显示笔形名称与图标） */
export type StrokeKind =
  | 'heng' // 横
  | 'shu' // 竖
  | 'hengzhe' // 横折
  | 'pie' // 撇
  | 'na' // 捺
  | 'dian' // 点
  | 'shuwangou'; // 竖弯钩（本批数据暂未使用，保留扩展）

export const STROKE_KIND_LABEL: Record<StrokeKind, string> = {
  heng: '横',
  shu: '竖',
  hengzhe: '横折',
  pie: '撇',
  na: '捺',
  dian: '点',
  shuwangou: '竖弯钩',
};

/**
 * 一笔的几何数据。
 * nodes[0]  = 起点（落笔处）
 * nodes[last] = 终点（抬笔处）
 * nodes[1..last-1] = 转折 / 弧度折点（0~2 个；直笔为空）
 */
export interface StrokeDef {
  id: string;
  /** 1 起始的笔序号，即练习稿上的编号 */
  index: number;
  /** 教学名称，如「上横」「横折」 */
  name: string;
  kind: StrokeKind;
  nodes: Point[];
  /** 编号徽章的摆放位置（默认取首点=起笔）；共用起点/拥挤时用于避让 */
  labelAt?: Point;
}

export type ProfileId = 'A' | 'B';

/** 可互换规则组：若干条有序链，链之间允许换序（链内顺序不变） */
export interface SwapRule {
  id: string;
  label: string;
  /** 每条链是一组必须按序书写的笔 id；不同链之间先后不限 */
  chains: string[][];
}

/** 一套笔顺解释（允许的先后规则） */
export interface RuleProfile {
  id: ProfileId;
  /** 如「解释甲 · 规范笔顺」 */
  name: string;
  shortName: string;
  /** 课堂口径说明 */
  description: string;
  /** 先后约束边：[a, b] 表示 a 必须先于 b（引擎会求传递闭包） */
  before: Array<[string, string]>;
  /** 互换规则（用于对照展示与「可互换」判定标注） */
  swapRules: SwapRule[];
  /** 收尾笔 id：过早书写时单独给出「收尾过早」判定 */
  closing: string[];
  /** 对照卡片上的顺序文字 */
  orderText: string;
  /** 与另一套解释的差异点说明 */
  diffNote: string;
}

export type GroupId = 'cross' | 'parallel' | 'repeat';

export interface GroupDef {
  id: GroupId;
  name: string;
  hint: string;
}

/** 课堂示例中的单步脚本：沿某笔合成一笔比划 */
export interface SampleStepSpec {
  strokeId: string;
  /** forward=沿起→终（默认）；reverse=沿终→起（反向写） */
  dir?: 'forward' | 'reverse';
  /** 与另一笔的路径按弧长混合，制造「两笔之间」的模糊笔道 */
  blendWith?: string;
  /** 混合比例 0=本笔 1=blendWith */
  blendT?: number;
  /** 确定性抖动幅度（格坐标单位），模拟手指/鼠标误差 */
  jitter?: number;
  note?: string;
}

export interface SampleScenario {
  id: string;
  title: string;
  /** 课堂标签，如「收尾过早」「笔序可交换」 */
  tag: string;
  description: string;
  steps: SampleStepSpec[];
}

export interface CharacterDef {
  id: string;
  char: string;
  pinyin: string;
  groupId: GroupId;
  /** 卡片标题，如「王 · 相交两笔的先后」 */
  title: string;
  focus: string;
  strokes: StrokeDef[];
  /** 容易把笔道身份认错的相邻笔对（相交/平行挨近），用于「跳笔」判定与提示 */
  confusionPairs?: Array<[string, string]>;
  /** 固定两份：[0]=解释甲（规范），[1]=解释乙（课堂灵活口径） */
  profiles: [RuleProfile, RuleProfile];
  samples: SampleScenario[];
}

/** 一次实际比划（鼠标/触屏轨迹，或课堂示例合成轨迹） */
export interface Attempt {
  id: string;
  charId: string;
  /** 原始采样点（格坐标），匹配与回放都用它 */
  points: Point[];
  createdAt: number;
  source: 'draw' | 'sample';
  sampleId?: string;
  sampleLabel?: string;
}

export type MatchStatus = 'matched' | 'ambiguous' | 'offpath';
export type Direction = 'forward' | 'reverse';

export interface Candidate {
  strokeId: string;
  /** 重采样后逐点平均距离（格坐标单位，越小越贴合） */
  score: number;
  orientation: Direction;
}

export interface GestureMatch {
  status: MatchStatus;
  /** 按贴合度排序的候选笔 */
  candidates: Candidate[];
  /** 最佳候选（offpath 时仍可能有 best，但 score 很大） */
  best: Candidate | null;
}

/** 顺序核对结论（每套解释各算一遍） */
export type OrderOutcome =
  | 'correct' // 符合当前解释，且与规范顺序一致
  | 'swap' // 符合当前解释，但属于该解释允许的换序
  | 'early' // 违反先后约束
  | 'closing-early' // 收尾笔写得过早
  | 'duplicate' // 重复描画已完成的笔
  | 'pending'; // 笔道待后续一笔区分

export interface GeoVerdict {
  status: MatchStatus;
  /** 最终认定的笔（模糊笔道被后续区分后回填） */
  strokeId: string | null;
  orientation: Direction | null;
  /** 同笔位置但反向书写 */
  reversed: boolean;
  /** 实际落到的笔不在当前可写集合内（串到/越到另一笔） */
  landedOther: boolean;
  /** 与当前建议笔构成易混邻笔（用于「跳笔」红色提示） */
  jumpLike: boolean;
  /** 该笔道是否曾处于待判断 */
  wasPending: boolean;
  /** 模糊时的候选笔 id（待判断挂起期间用于清单高亮） */
  candidateIds: string[];
  /** 被第几条（attempt 下标）后续笔区分 */
  resolvedBy?: number;
}

export interface OrderVerdict {
  profileId: ProfileId;
  outcome: OrderOutcome;
  /** 写这一笔之前尚缺的先行笔 */
  missing: string[];
  /** 人读说明 */
  message: string;
  /** 本笔处理后，接下来还能写的笔 id */
  allowedNext: string[];
  /** 本笔处理后已落定的笔 id 顺序 */
  committed: string[];
}

export interface AttemptVerdict {
  attemptIndex: number;
  attemptId: string;
  geo: GeoVerdict;
  order: OrderVerdict;
  /** 汇总给日志行的一句话 */
  summary: string;
}

export interface EvalResult {
  profileId: ProfileId;
  verdicts: AttemptVerdict[];
  /** 已落定笔 id（按书写顺序） */
  committed: string[];
  done: string[];
  /** 当前状态下所有可写笔 id */
  allowedNext: string[];
  /** 规范序号最小的可写笔（画板高亮主目标） */
  focusStrokeId: string | null;
  /** 仍未区分的待判断笔所在 attempt 下标 */
  pendingIndex: number | null;
}

/** 导出用：一次会话（某字的全部比划） */
export type SessionMap = Record<string, Attempt[]>;

export interface ReplayRequest {
  nonce: number;
  points: Point[];
  title: string;
  /** 回放笔道颜色 */
  tone?: 'ink' | 'cinnabar' | 'blue';
}
