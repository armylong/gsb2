export const DAY_MS = 24 * 60 * 60 * 1000;

export type Layout = "standard" | "compact" | "poster";

export const LAYOUT_LABEL: Record<Layout, string> = {
  standard: "标准版",
  compact: "紧凑版",
  poster: "海报版",
};

export interface PageContent {
  title: string;
  subtitle: string;
  footer?: string;
  layout: Layout;
}

/** 一天内的可用时段，单位毫秒（相对零点）。 */
export interface AvailabilityWindow {
  start: number;
  end: number;
}

export interface SignConfig {
  id: string;
  name: string;
  location: string;
  windows: AvailabilityWindow[];
  refreshMs: number;
  layoutSwitchMs: number;
  initialPage: PageContent;
}

export type JobStatus = "queued" | "refreshing" | "done" | "expired";

export interface JobState {
  id: string;
  dispatchId: string;
  dispatchSeq: number;
  signId: string;
  content: PageContent;
  enqueuedAt: number;
  expiresAt: number;
  status: JobStatus;
  attempts: number;
  startedAt: number | null;
  completedAt: number | null;
  expiredAt: number | null;
  abortedAt: number | null;
}

export interface DisplayRecord {
  at: number;
  page: PageContent;
  dispatchId: string | null;
  dispatchSeq: number | null;
  jobId: string | null;
  kind: "initial" | "refresh";
}

export interface PhaseInfo {
  writeStart: number;
  writeEnd: number;
  layoutStart: number | null;
  layoutEnd: number | null;
  layoutChanged: boolean;
  completesAt: number;
}

export interface ActiveRefresh {
  job: JobState;
  startedAt: number;
  phases: PhaseInfo;
  previousPage: PageContent;
}

export interface DispatchState {
  id: string;
  seq: number;
  content: PageContent;
  targets: string[];
  sentAt: number;
  expiresAt: number;
  note: string;
}

export interface DispatchInput {
  content: PageContent;
  targets: string[];
  ttlMs: number;
  note?: string;
}

export type SimEventKind =
  | "dispatch"
  | "start"
  | "complete"
  | "power-off"
  | "power-on"
  | "abort"
  | "expire"
  | "overlap";

export interface SimEvent {
  at: number;
  kind: SimEventKind;
  signId?: string;
  dispatchId?: string;
  jobId?: string;
  aSignId?: string;
  bSignId?: string;
  endAt?: number;
  message: string;
}

export interface JobSnapshot {
  id: string;
  dispatchId: string;
  dispatchSeq: number;
  signId: string;
  content: PageContent;
  enqueuedAt: number;
  expiresAt: number;
  status: JobStatus;
  attempts: number;
  startedAt: number | null;
  completedAt: number | null;
  expiredAt: number | null;
  abortedAt: number | null;
}

export interface ActiveSnapshot {
  jobId: string;
  dispatchId: string;
  dispatchSeq: number;
  content: PageContent;
  startedAt: number;
  phases: PhaseInfo;
  previousPage: PageContent;
}

export interface SignSnapshot {
  config: SignConfig;
  power: boolean;
  active: ActiveSnapshot | null;
  queue: JobSnapshot[];
  jobs: JobSnapshot[];
  displayed: PageContent;
  displayRecords: DisplayRecord[];
  lastCompletedAt: number | null;
}

export interface SimSnapshot {
  now: number;
  startAt: number;
  signs: SignSnapshot[];
  dispatches: DispatchState[];
  events: SimEvent[];
}

export type SignPhase =
  | "standby"
  | "queued"
  | "refreshing"
  | "done"
  | "waiting-power"
  | "offline";

export type ScriptStep =
  | {
      at: number;
      kind: "dispatch";
      targets: string[];
      content: PageContent;
      ttlMs: number;
      note: string;
    }
  | {
      at: number;
      kind: "power";
      signId: string;
      on: boolean;
      note: string;
    };

export interface Scenario {
  id: string;
  name: string;
  short: string;
  description: string;
  startAt: number;
  durationMs: number;
  steps: ScriptStep[];
  focusSignId?: string;
}

export type RecordedOp =
  | {
      seq: number;
      at: number;
      kind: "dispatch";
      input: DispatchInput;
      source: "script" | "manual";
    }
  | {
      seq: number;
      at: number;
      kind: "power";
      signId: string;
      on: boolean;
      source: "script" | "manual";
    };

export interface LayoutOverlap {
  aSignId: string;
  bSignId: string;
  start: number;
  end: number;
}
