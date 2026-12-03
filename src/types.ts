export type Role = 'holder' | 'waiter' | 'idle';

export interface OutlineLine {
  id: string;
  title: string;
  note: string;
}

export interface OutlineDoc {
  id: string;
  name: string;
  version: number;
  updatedAt: number;
  updatedBy: string;
  lines: OutlineLine[];
  isPractice?: boolean;
  parentDocId?: string;
  sourceVersion?: number;
}

export interface LockState {
  holderTabId: string;
  holderName: string;
  baseVersion: number;
  leaseMs: number;
  heartbeatAt: number;
  acquiredAt: number;
}

export interface PresenceEntry {
  tabId: string;
  name: string;
  letter: string;
  seenAt: number;
  crashed: boolean;
  currentDoc: string | null;
}

export interface RequestState {
  id: string;
  docId: string;
  fromTabId: string;
  fromName: string;
  createdAt: number;
}

export interface ContestState {
  docId: string;
  startedAt: number;
  fireAt: number;
}

export type LogLevel = 'info' | 'success' | 'warn' | 'error' | 'system';

export interface LogEntry {
  id: string;
  t: number;
  level: LogLevel;
  text: string;
}

export interface RecoveryNotice {
  docId: string;
  docName: string;
  takenOverBy: string;
  currentVersion: number;
  myDraftVersion: number;
  practiceDocId?: string;
}

export interface Snapshot {
  tabId: string;
  tabName: string;
  letter: string;
  crashed: boolean;
  leaseMs: number;
  currentDocId: string;
  docs: OutlineDoc[];
  role: Role;
  holderName: string | null;
  baseVersion: number | null;
  leaseRemainingMs: number | null;
  peers: PresenceEntry[];
  requests: RequestState[];
  contest: ContestState | null;
  contestArmed: boolean;
  contestFireAt: number | null;
  buffer: OutlineLine[];
  draftSaved: boolean;
  delayedSaving: boolean;
  recoveryNotice: RecoveryNotice | null;
  logs: LogEntry[];
}

export interface CrossTabMessage {
  type: 'ping' | 'log';
  tabId: string;
  t: number;
  text?: string;
  level?: LogLevel;
}
