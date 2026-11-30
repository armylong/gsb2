export type IllustrationId =
  | 'ice'
  | 'water'
  | 'steam'
  | 'condense'
  | 'mix-orange'
  | 'mix-green'
  | 'mix-purple';

export type ProgramMode = 'rewind' | 'legend-edit';

export interface StepDefinition {
  id: string;
  kicker: string;
  title: string;
  body: string;
  illustration: IllustrationId;
  accent: string;
  showLegend: boolean;
  showAnswer: boolean;
  legend: string;
  answer: string;
}

export interface Program {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  mode: ProgramMode;
  description: string;
  accent: string;
  steps: StepDefinition[];
}

/** 控制端本地草稿：按步骤各存一份，预览与改图例都不外发。 */
export interface StepDraft {
  showLegend: boolean;
  showAnswer: boolean;
  legend: string;
}

export interface PublishIdentity {
  ownerId: string;
  ownerLabel: string;
  leaseEpoch: number;
}

/** 一次已经推给展示端的画面；只有“发布”动作会更新它。 */
export interface SceneSnapshot {
  showId: string;
  sessionId: string;
  programId: string;
  programTitle: string;
  programBadge: string;
  revision: number;
  stepId: string;
  stepIndex: number;
  stepCount: number;
  kicker: string;
  title: string;
  body: string;
  illustration: IllustrationId;
  accent: string;
  showLegend: boolean;
  showAnswer: boolean;
  legend: string;
  answer: string;
  publishedAt: number;
  publishedBy: PublishIdentity;
  direction: 'forward' | 'backward' | 'same';
}

export interface ShowConfig {
  showId: string;
  programId: string;
  updatedAt: number;
  /** 重置本场时更换；展示端据此丢弃旧场次的画面。 */
  sessionId: string;
}

export type TakeoverReason = 'initial' | 'released' | 'stale-lease';

export interface TakeoverInfo {
  at: number;
  reason: TakeoverReason;
  basis: string;
  previousOwnerId: string | null;
  previousOwnerLabel: string | null;
  previousEpoch: number | null;
  screenRevision: number | null;
  screenStepIndex: number | null;
}

export interface Lease {
  ownerId: string;
  ownerLabel: string;
  epoch: number;
  acquiredAt: number;
  heartbeatAt: number;
  expiresAt: number;
  releasedAt: number | null;
  takeover: TakeoverInfo;
}

export interface DisplayAck {
  revision: number;
  stepIndex: number;
  stepId: string;
  stepTitle: string;
  appliedAt: number;
  publishedAt: number;
}

export interface DisplayPresence {
  displayId: string;
  label: string;
  connectedAt: number;
  heartbeatAt: number;
  expiresAt: number;
  lagMs: number;
  simulatedDelayMs: number;
  ack: DisplayAck | null;
}

export type LeaseHealth = 'none' | 'active' | 'released' | 'stale';
