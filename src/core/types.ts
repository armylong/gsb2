// 拼装包 / 合并包的数据模型

/** 附件文件(小图、零件展开图等),内容用 data URL 内联 */
export interface AttachmentFile {
  /** 包内路径,例如 assets/body.svg —— 同名不等于同内容 */
  path: string;
  /** MIME 类型 */
  mime: string;
  /** 内联内容(data URL),内容哈希由它计算 */
  content: string;
}

/** 卡片里的一处引用:附件或跳转目标 */
export interface CardRef {
  /** 引用种类:附件 / 跳转 */
  kind: 'attachment' | 'jump';
  /** attachment 时是文件路径;jump 时是目标卡片 id */
  target: string;
  /** 出现在第几步(0 起),卡片头图等不属于任何步骤时为 -1 */
  step: number;
  /** 引用处的说明文字,便于在页面上解释 */
  label: string;
}

/** 单步拼装说明 */
export interface AssemblyStep {
  title: string;
  text: string;
  /** 该步骤引用的小图路径 */
  image?: string;
}

/** 一张拼装卡片 */
export interface InstructionCard {
  id: string;
  title: string;
  /** 卡片头图路径(可选) */
  cover?: string;
  steps: AssemblyStep[];
  /** 步骤之外的跳转目标,例如“完成后见收尾” */
  jumps: string[];
  /** 卡片版本标签,由出包小组自填 */
  version?: string;
}

/** 一份拼装讲解包(导入 / 内置样本都是这个结构) */
export interface InstructionPackage {
  /** 判别字段:普通讲解包 */
  kind: 'instruction-package';
  packageId: string;
  name: string;
  group: string;
  revision: string;
  cards: InstructionCard[];
  files: AttachmentFile[];
}

/** 一张卡片的引用诊断结果 */
export interface CardDiagnostic {
  cardId: string;
  missingAttachments: string[];
  missingJumps: string[];
  /** 卡片在本包内是否完全可用(所有引用都能在包内解析) */
  usable: boolean;
}

/** 一包的整体诊断 */
export interface PackageAnalysis {
  refs: CardRef[];
  perCard: CardDiagnostic[];
  /** 包内没有任何卡片引用的文件 */
  unreferencedFiles: string[];
  usableCardIds: string[];
  brokenCardIds: string[];
}

/** 合并报告中的一条决定 / 说明 */
export interface MergeReportEntry {
  level: 'info' | 'warning';
  text: string;
}

/** 合并包里记录的一处跳转最终落点 */
export interface JumpResolution {
  fromCard: string;
  targetId: string;
  /** 合并后实际跳转到的卡片 id;目标缺失时为 null */
  resolvedId: string | null;
}

/** 导出 / 读入的合并包结构 */
export interface MergedPackage {
  /** 判别字段:合并包 —— 再读入时直接打开预览,不进入核对流程 */
  kind: 'merged-package';
  name: string;
  createdAt: string;
  cards: InstructionCard[];
  files: AttachmentFile[];
  jumpResolutions: JumpResolution[];
  report: MergeReportEntry[];
  /** 每张卡片来自哪边(或两边同内容共用) */
  cardOrigins: Record<string, string>;
  sourceInfo: {
    a: { packageId: string; name: string; revision: string };
    b: { packageId: string; name: string; revision: string };
  };
}

/** 加载到槽位里的一包(带哈希与诊断) */
export interface LoadedSide {
  pkg: InstructionPackage;
  cardHash: Record<string, string>;
  fileHash: Record<string, string>;
  analysis: PackageAnalysis;
}

/** 一张卡片在某一边的版本信息 */
export interface CardVariant {
  side: 'A' | 'B';
  card: InstructionCard;
  hash: string;
}

/** 跨包按 cardId 归并出的一组同名卡片 */
export interface CardGroup {
  id: string;
  title: string;
  variants: CardVariant[];
  /** 组内版本哈希是否完全相同 */
  identical: boolean;
  /** 决定:保留哪一边,还是两边都留 */
  selection: 'A' | 'B' | 'both';
  /** 用户是否已确认(未确认的决定在换包后不沿用) */
  confirmed: boolean;
  /** 系统给出的默认理由 / 用户看到的解释 */
  rationale: string;
}

/** 跨包按内容哈希归并出的一组附件 */
export interface FileGroup {
  /** 内容哈希 */
  hash: string;
  /** 各边的实际路径 */
  occurrences: { side: 'A' | 'B'; path: string; mime: string }[];
  /** 内容相同但路径不同(可共用的依据) */
  sameContentDifferentPath: boolean;
}

/** 路径维度的同名文件对照(用于“同名不同内容”提示) */
export interface SameNameRow {
  path: string;
  a?: { hash: string; mime: string };
  b?: { hash: string; mime: string };
  sameContent: boolean;
}
