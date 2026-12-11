import type {
  ApiErrorBody,
  DutyNote,
  HistoryPayload,
  NotesResponse,
  Reading,
  ReadingStatus,
  Station,
  StationsResponse,
  SubmitNoteResponse,
} from '../shared/types';

export interface BootstrapResponse {
  stations: Station[];
  dataVersion: string;
  readings: Reading[];
}

export class ApiError extends Error {
  readonly status: number | null;
  readonly code: string;
  constructor(message: string, status: number | null, code = 'unknown') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(
  input: string,
  init: RequestInit & { signal?: AbortSignal } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(input, {
      ...init,
      headers: { Accept: 'application/json', ...(init.headers ?? {}) },
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError('网络连接中断，请稍后重试', null, 'network');
  }
  if (!response.ok) {
    let code = `http_${response.status}`;
    try {
      const body = (await response.json()) as ApiErrorBody;
      if (body?.error) code = body.error;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(`服务返回 ${response.status}`, response.status, code);
  }
  return (await response.json()) as T;
}

export const api = {
  bootstrap: (signal: AbortSignal) => requestJson<BootstrapResponse>('/api/bootstrap', { signal }),

  reading: (stationId: string, signal: AbortSignal) =>
    requestJson<Reading>(`/api/stations/${encodeURIComponent(stationId)}/reading`, {
      signal,
      cache: 'no-store',
    }),

  notes: (stationId: string, signal: AbortSignal) =>
    requestJson<NotesResponse>(`/api/stations/${encodeURIComponent(stationId)}/notes`, { signal }),

  history: (stationId: string, signal: AbortSignal) =>
    requestJson<HistoryPayload>(`/api/stations/${encodeURIComponent(stationId)}/history`, {
      signal,
    }),

  submitNote: (
    stationId: string,
    body: { requestId: string; text: string; author: string },
    signal: AbortSignal,
  ) =>
    requestJson<SubmitNoteResponse>(`/api/stations/${encodeURIComponent(stationId)}/notes`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
};

export type { DutyNote, HistoryPayload, Reading, ReadingStatus, Station, NotesResponse };
