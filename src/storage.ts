import { Attempt, ZeroSession } from './model';

const ZKEY = 'odm.zeros.v1';
const AKEY = 'odm.attempts.v1';

export function loadZeros(): Record<string, ZeroSession> {
  try {
    const s = localStorage.getItem(ZKEY);
    return s ? (JSON.parse(s) as Record<string, ZeroSession>) : {};
  } catch {
    return {};
  }
}

export function saveZeros(z: Record<string, ZeroSession>) {
  try {
    localStorage.setItem(ZKEY, JSON.stringify(z));
  } catch {
    /* ignore */
  }
}

export function loadAttempts(): Attempt[] {
  try {
    const s = localStorage.getItem(AKEY);
    return s ? (JSON.parse(s) as Attempt[]) : [];
  } catch {
    return [];
  }
}

export function saveAttempts(a: Attempt[]) {
  try {
    localStorage.setItem(AKEY, JSON.stringify(a));
  } catch {
    /* ignore */
  }
}
