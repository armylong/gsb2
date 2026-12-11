// Shared contract between the local server and the browser workbench.
// Keep this module free of Node-only imports: it is bundled into the client.

export type ReadingStatus = 'normal' | 'warning' | 'critical';

/** Deterministic signal parameters: the same station always produces the same curve. */
export interface StationSignal {
  baseline: number;
  amplitude: number;
  /** Minutes of the dominant daily-ish oscillation. */
  periodMin: number;
  phaseMin: number;
  noise: number;
  /** Adds short excursions so warning/critical states genuinely occur. */
  spikeChance: number;
}

export interface Station {
  id: string;
  name: string;
  area: string;
  line: string;
  equipment: string;
  metricName: string;
  unit: string;
  decimals: number;
  nominal: number;
  warning: number;
  critical: number;
  signal: StationSignal;
}

export interface Reading {
  stationId: string;
  value: number;
  unit: string;
  metricName: string;
  sampledAt: number;
  status: ReadingStatus;
  nominal: number;
  warning: number;
  critical: number;
  dataVersion: string;
}

export interface DutyNote {
  id: string;
  stationId: string;
  text: string;
  author: string;
  createdAt: number;
  source: 'seed' | 'local';
}

export interface HistoryPayload {
  stationId: string;
  metricName: string;
  unit: string;
  decimals: number;
  nominal: number;
  warning: number;
  critical: number;
  /** Epoch ms of the first sample. */
  from: number;
  stepMs: number;
  count: number;
  values: number[];
  generatedAt: number;
  dataVersion: string;
  /** Stable fingerprint of this payload; the client can prove it is not another station's. */
  fingerprint: string;
}

export interface StationsResponse {
  stations: Station[];
  dataVersion: string;
}

export interface NotesResponse {
  stationId: string;
  notes: DutyNote[];
  dataVersion: string;
}

export interface SubmitNoteResponse {
  requestId: string;
  note: DutyNote;
  duplicate: boolean;
}

export interface ApiErrorBody {
  error: string;
  detail?: string;
}

export function statusForValue(
  value: number,
  warning: number,
  critical: number,
): ReadingStatus {
  if (value >= critical) return 'critical';
  if (value >= warning) return 'warning';
  return 'normal';
}

export const STATUS_LABEL: Record<ReadingStatus, string> = {
  normal: '正常',
  warning: '预警',
  critical: '临界',
};
