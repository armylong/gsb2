import type { PracticeRecord } from './types';

const STORAGE_KEY = 'rename-practice-bench:records:v1';
const MAX_RECORDS = 50;

export function loadRecords(): PracticeRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PracticeRecord[];
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [];
  }
}

export function persistRecords(records: PracticeRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)));
  } catch {
    // 存储不可用（隐私模式/配额）时静默降级为内存态
  }
}

export function addRecord(record: PracticeRecord): PracticeRecord[] {
  const next = [record, ...loadRecords().filter((r) => r.id !== record.id)].slice(0, MAX_RECORDS);
  persistRecords(next);
  return next;
}

export function deleteRecord(id: string): PracticeRecord[] {
  const next = loadRecords().filter((r) => r.id !== id);
  persistRecords(next);
  return next;
}

export function clearRecords(): void {
  persistRecords([]);
}

export function downloadRecordJson(record: PracticeRecord): void {
  const blob = new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `rename-practice-${record.scenarioId}-${new Date(record.savedAt).toISOString().replace(/[:.]/g, '-')}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
