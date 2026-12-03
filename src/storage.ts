import type { LogEntry, LogLevel, OutlineDoc, OutlineLine } from './types';

const PREFIX = 'ocd:';
export const DOC_PREFIX = `${PREFIX}doc:`;
export const LOCK_PREFIX = `${PREFIX}lock:`;

export const KEYS = {
  docs: (id: string) => `${DOC_PREFIX}${id}`,
  lock: (id: string) => `${LOCK_PREFIX}${id}`,
  presence: `${PREFIX}presence`,
  request: (id: string) => `${PREFIX}req:${id}`,
  contest: `${PREFIX}contest`,
  seed: `${PREFIX}seeded:v1`,
} as const;

export function readJSON<T>(key: string): T | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeJSON(key: string, value: unknown): void {
  if (value === null || value === undefined) {
    localStorage.removeItem(key);
  } else {
    localStorage.setItem(key, JSON.stringify(value));
  }
}

/** 读取-修改-写回的 CAS 原语；updater 返回 null 表示删除该 key。 */
export function mutateJSON<T>(
  key: string,
  updater: (prev: T | null) => T | null,
): { value: T | null; changed: boolean } {
  const prev = readJSON<T>(key);
  const next = updater(prev);
  writeJSON(key, next);
  return { value: next, changed: JSON.stringify(prev) !== JSON.stringify(next) };
}

export function listDocKeys(): string[] {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(DOC_PREFIX)) out.push(k);
  }
  // 按 key 排序保证各窗口顺序稳定；练习副本 id 含时间戳，天然排在初始提纲之后
  return out.sort();
}

export function lockKeyForDoc(docKey: string): string {
  return docKey.replace(DOC_PREFIX, LOCK_PREFIX);
}

export function docIdFromDocKey(docKey: string): string {
  return docKey.slice(DOC_PREFIX.length);
}

export function clearAll(): void {
  const doomed: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(PREFIX)) doomed.push(k);
  }
  doomed.forEach((k) => localStorage.removeItem(k));
  sessionStorage.clear();
}

let seq = 0;
export function uid(prefix = 'id'): string {
  seq += 1;
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}_${seq.toString(36)}_${rand}`;
}

const LOG_KEY = 'ocd:log';

export function readLogs(): LogEntry[] {
  try {
    return JSON.parse(sessionStorage.getItem(LOG_KEY) ?? '[]') as LogEntry[];
  } catch {
    return [];
  }
}

export function appendLog(level: LogLevel, text: string): LogEntry[] {
  const logs = readLogs();
  logs.push({ id: uid('log'), t: Date.now(), level, text });
  const trimmed = logs.slice(-200);
  sessionStorage.setItem(LOG_KEY, JSON.stringify(trimmed));
  return trimmed;
}

export function clearLogs(): void {
  sessionStorage.removeItem(LOG_KEY);
}

export function draftKey(docId: string, tabId: string): string {
  return `${PREFIX}draft:${docId}:${tabId}`;
}

export function readDraft(docId: string, tabId: string): OutlineLine[] | null {
  return readJSON<OutlineLine[]>(draftKey(docId, tabId));
}

export function writeDraft(docId: string, tabId: string, lines: OutlineLine[]): void {
  writeJSON(draftKey(docId, tabId), lines);
}

export function clearDraft(docId: string, tabId: string): void {
  localStorage.removeItem(draftKey(docId, tabId));
}

export function cloneLines(lines: OutlineLine[]): OutlineLine[] {
  return lines.map((l) => ({ ...l }));
}

function line(title: string, note: string): OutlineLine {
  return { id: uid('ln'), title, note };
}

export function seedDocs(): OutlineDoc[] {
  const now = Date.now();
  const a: OutlineDoc = {
    id: 'doc-outline-a',
    name: '示例提纲 · 产品发布宣讲',
    version: 1,
    updatedAt: now,
    updatedBy: '系统',
    lines: [
      line('开场：本次发布解决了什么问题', '用一个客户故事切入，控制在 2 分钟内'),
      line('核心功能演示', '准备三个关键截图，备注演示顺序与备用方案'),
      line('定价与上线节奏', '备注：价格表以最新邮件为准，先不写死数字'),
      line('Q&A 预案', '收集售前同学最常被问到的五个问题'),
    ],
  };
  const b: OutlineDoc = {
    id: 'doc-outline-b',
    name: '不相关提纲 · 季度复盘',
    version: 1,
    updatedAt: now,
    updatedBy: '系统',
    lines: [
      line('本季关键指标回顾', '附上数据看板链接'),
      line('做得好的三件事', '每件配一个具体例子'),
      line('没达成的目标与原因', '对事不对人，写清客观约束'),
      line('下季度行动项', '每条都要有负责人和截止时间'),
    ],
  };
  writeJSON(KEYS.docs(a.id), a);
  writeJSON(KEYS.docs(b.id), b);
  writeJSON(KEYS.seed, { at: now });
  return [a, b];
}
