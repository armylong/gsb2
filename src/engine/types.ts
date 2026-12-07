// 改名练习台的核心领域类型。全部数据均为浏览器内的假数据，不接触真实文件系统。

/** 目录的大小写规则：sensitive = 区分大小写（如 Linux/部分 macOS 卷）；insensitive = 不区分（如 Windows/macOS 默认卷） */
export type CaseMode = 'sensitive' | 'insensitive';

export type SortKey = 'order' | 'name' | 'size' | 'mtime';

/** 模拟目录中的一个文件（稳定 id 不随改名变化） */
export interface FakeFile {
  id: string;
  /** 当前完整文件名（含扩展名），执行改名时只改这个字段 */
  name: string;
  /** 大小，单位 KB */
  sizeKb: number;
  /** 修改时间展示文本 */
  mtime: string;
  /** 图片类型标签，仅用于展示（txt 用于混入一个非图片文件） */
  kind: 'png' | 'jpg' | 'jpeg' | 'gif' | 'webp' | 'svg' | 'txt';
}

export type RuleKind = 'stripPrefix' | 'stripSuffix' | 'replace' | 'number';

interface RuleBase {
  id: string;
  kind: RuleKind;
  enabled: boolean;
}

/** 删除文件名前缀（按文本长度或精确文本） */
export interface StripPrefixRule extends RuleBase {
  kind: 'stripPrefix';
  text: string;
}

/** 删除文件名后缀（扩展名之外的尾部文本） */
export interface StripSuffixRule extends RuleBase {
  kind: 'stripSuffix';
  text: string;
}

/** 查找并替换一段文字 */
export interface ReplaceRule extends RuleBase {
  kind: 'replace';
  find: string;
  replacement: string;
  caseSensitive: boolean;
}

/** 按当前顺序补编号 */
export interface NumberRule extends RuleBase {
  kind: 'number';
  placement: 'prefix' | 'suffix';
  start: number;
  step: number;
  pad: number;
  /** 编号与相邻文字之间的连接符 */
  separator: string;
}

export type Rule = StripPrefixRule | StripSuffixRule | ReplaceRule | NumberRule;

/** 用户对某一项预览目标名的手工覆盖（以文件 id 为键，排序/筛选变化不丢失） */
export type OverrideMap = Record<string, string>;

export type IssueLevel = 'error' | 'warn' | 'info';

export interface PreviewIssue {
  /** 机器可读代码，UI 据此分类说明 */
  code:
    | 'duplicate-target'
    | 'collision-stationary'
    | 'case-only-change'
    | 'case-variant-in-dir'
    | 'swap-cycle'
    | 'multi-cycle'
    | 'unchanged'
    | 'empty-name'
    | 'bad-extension';
  level: IssueLevel;
  title: string;
  message: string;
  /** 相关文件 id（冲突双方/循环成员） */
  relatedIds?: string[];
  /** 冲突涉及的名字（展示用） */
  names?: string[];
}

export interface PreviewRow {
  id: string;
  /** 计算时该文件在模拟目录中的当前全名 */
  currentName: string;
  base: string;
  ext: string;
  /** 规则管线生成的主名（不含扩展名处理） */
  ruleBase: string;
  /** 规则生成的完整目标名（扩展名默认保持原样） */
  ruleName: string;
  /** 最终目标全名：手工覆盖优先，否则用规则结果 */
  targetName: string;
  /** 目标主名（输入框编辑的部分；扩展名单独展示） */
  targetBase: string;
  /** 是否为手工填写 */
  manual: boolean;
  /** 编号规则给这一项分配的数字（若有启用的编号规则） */
  numberValue?: number;
  /** 该行命中的问题 */
  issues: PreviewIssue[];
  /** 相对于上一次排序/筛选基线，规则结果是否发生变化 */
  changedFrom?: string;
}

export interface PreviewResult {
  rows: PreviewRow[];
  issues: PreviewIssue[];
  /** 按问题代码聚合的分类，便于面板分区说明 */
  groups: Record<string, PreviewIssue[]>;
  hasError: boolean;
  /** 依赖图中检测到的互换/多向循环（可安全中转执行） */
  cycles: CycleInfo[];
}

export interface CycleInfo {
  /** 循环涉及的文件 id，按依赖顺序 */
  ids: string[];
  /** 形如 A→B→C→A 的名字链 */
  chain: string[];
  length: number;
  kind: 'swap' | 'multi' | 'case-self';
}

export type StepKind = 'stage-temp' | 'direct-rename' | 'finish-temp';

export interface PlanStep {
  /** 从 1 开始的顺序号 */
  no: number;
  kind: StepKind;
  fileId: string;
  /** 这一步执行前该文件的名字 */
  from: string;
  /** 这一步执行后该文件的名字 */
  to: string;
  /** 给人看的操作说明 */
  title: string;
  detail: string;
  /** 所属阶段分组 */
  phase: string;
}

export interface RenamePlan {
  id: string;
  createdAt: number;
  scenarioId: string;
  caseMode: CaseMode;
  /** 计划依据的扩展名保留开关 */
  keepExtension: boolean;
  /** 计划生成时目录中每个文件的 id→当前名 快照（执行前基线） */
  baseline: Record<string, string>;
  steps: PlanStep[];
  preview: PreviewResult;
  /** 计划依据的规则与覆盖，存档对照用 */
  rules: Rule[];
  overrides: OverrideMap;
  orderIds: string[];
  /** 目标名映射 id→targetName */
  targets: Record<string, string>;
  /** 计划是否包含需要临时名中转的循环 */
  hasCycles: boolean;
  /** 计划中被外部改动破坏的检查结果（重新校验时填充） */
  staleProblems: StaleProblem[];
}

export interface StaleProblem {
  code: 'source-missing' | 'source-renamed' | 'target-occupied' | 'extra-file' | 'plan-name-drift' | 'dir-drift';
  message: string;
  stepNo?: number;
  relatedIds?: string[];
}

export type StepStatus = 'pending' | 'running' | 'done' | 'failed';

export interface StepRecord {
  step: PlanStep;
  status: StepStatus;
  error?: string;
}

export interface AppliedOp {
  stepNo: number;
  fileId: string;
  from: string;
  to: string;
}

export interface VerificationItem {
  id: string;
  expected: string;
  actual: string;
  ok: boolean;
}

export interface RollbackReport {
  rolledBackSteps: number;
  reversedOps: AppliedOp[];
  /** 与计划基线（执行前目录）核对 */
  baselineCheck: VerificationItem[];
  baselineOk: boolean;
  /** 与练习场景最初的假数据核对 */
  originCheck: VerificationItem[];
  originOk: boolean;
  /** 是否还残留临时名 */
  tempResidue: string[];
  tempClean: boolean;
  ok: boolean;
  summary: string;
}

export type ExecStatus = 'idle' | 'running' | 'paused' | 'failed' | 'completed' | 'rolledback';

export interface ExecutionState {
  planId: string;
  status: ExecStatus;
  records: StepRecord[];
  applied: AppliedOp[];
  /** 指定在第几步（1-based）模拟失败；null 表示不注入 */
  failureStepNo: number | null;
  failureMessage?: string;
  /** 失败发生在第几步 */
  failedAtStepNo?: number;
  rollback?: RollbackReport;
  startedAt?: number;
  finishedAt?: number;
}

/** 一条保存的练习记录（localStorage） */
export interface PracticeRecord {
  id: string;
  savedAt: number;
  scenarioId: string;
  scenarioTitle: string;
  caseMode: CaseMode;
  rules: Rule[];
  overrides: OverrideMap;
  /** 原预览：计划生成时的行快照 */
  previewSnapshot: PreviewRow[];
  /** 有序清单快照 */
  stepsSnapshot: PlanStep[];
  /** 执行设置与结果 */
  execution: {
    failureStepNo: number | null;
    status: ExecStatus;
    records: StepRecord[];
    applied: AppliedOp[];
    rollback?: RollbackReport;
    /** 执行/回滚后目录的 id→name */
    finalNames: Record<string, string>;
  };
  /** 场景初始文件，用于对照“改名前后” */
  originFiles: FakeFile[];
  note?: string;
}
