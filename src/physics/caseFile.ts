// 案例文件的序列化 / 解析 / 校验，以及浏览器下载与文件读取。
import type { CaseState, Vec } from './types';

export const FILE_EXT = '.hangcase.json';
export const FILE_KIND = 'hangframe-case';
export const FILE_VERSION = 1;

export interface CaseFileEnvelope {
  format: 'hangframe-file';
  version: 1;
  savedAt: string;
  units: { coordinate: '练习单位 u（x 右、y 下）'; force: '练习力单位 F' };
  case: CaseState;
}

export function serializeCase(state: CaseState): string {
  const envelope: CaseFileEnvelope = {
    format: 'hangframe-file',
    version: FILE_VERSION,
    savedAt: new Date().toISOString(),
    units: { coordinate: '练习单位 u（x 右、y 下）', force: '练习力单位 F' },
    case: state,
  };
  return JSON.stringify(envelope, null, 2);
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function asVec(v: unknown): v is Vec {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return isFiniteNum(o.x) && isFiniteNum(o.y);
}

/** 宽松但完整的校验：字段齐全、数值有限、关键范围合理。 */
export function validateCase(raw: unknown): { ok: true; state: CaseState } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '文件内容不是 JSON 对象。' };
  const env = raw as Record<string, unknown>;
  const state = (env.format === 'hangframe-file' ? env.case : raw) as Record<string, unknown> | undefined;
  if (!state || typeof state !== 'object') return { ok: false, error: '缺少 case 数据。' };
  if (state.format !== FILE_KIND) return { ok: false, error: `不是挂框案例文件（format=${String(state.format)}）。` };
  if (state.version !== FILE_VERSION) return { ok: false, error: `不支持的文件版本：${String(state.version)}。` };
  if (state.mode !== 'single' && state.mode !== 'double') {
    return { ok: false, error: `挂法模式无效：${String(state.mode)}。` };
  }
  const frame = state.frame as Record<string, unknown> | undefined;
  const supports = state.supports as Record<string, unknown> | undefined;
  const wire = state.wire as Record<string, unknown> | undefined;
  if (!frame || !supports || !wire) return { ok: false, error: '缺少 frame / supports / wire 区段。' };

  const num = (o: Record<string, unknown>, k: string, label: string): number => {
    const v = o[k];
    if (!isFiniteNum(v)) throw new Error(`${label}（${k}）必须是有限数字。`);
    return v;
  };
  try {
    if (!asVec(frame.center)) throw new Error('框中心坐标无效。');
    if (!asVec(frame.comOffset)) throw new Error('重心偏移无效。');
    for (const k of ['width', 'height', 'angleDeg', 'anchorInsetX', 'anchorInsetTop', 'weight']) {
      num(frame, k, '画框参数');
    }
    if ((frame.width as number) < 10 || (frame.width as number) > 400) throw new Error('框宽超出合理范围（10–400 u）。');
    if ((frame.height as number) < 10 || (frame.height as number) > 400) throw new Error('框高超出合理范围（10–400 u）。');
    if ((frame.weight as number) <= 0) throw new Error('框重必须为正数。');
    if (!asVec(supports.single) || !asVec(supports.left) || !asVec(supports.right)) {
      throw new Error('墙面支点坐标不完整。');
    }
    const total = num(wire, 'total', '挂线总长');
    const leftLen = num(wire, 'leftLen', '左头线长');
    if (total <= 0 || total > 10000) throw new Error('挂线总长超出合理范围。');
    if (leftLen < 0 || leftLen > total) throw new Error('左头线长必须在 0 与总长之间。');

    const out: CaseState = {
      format: FILE_KIND,
      version: FILE_VERSION,
      mode: state.mode as CaseState['mode'],
      frame: {
        width: frame.width as number,
        height: frame.height as number,
        center: { ...(frame.center as Vec) },
        angleDeg: frame.angleDeg as number,
        comOffset: { ...(frame.comOffset as Vec) },
        anchorInsetX: frame.anchorInsetX as number,
        anchorInsetTop: frame.anchorInsetTop as number,
        weight: frame.weight as number,
      },
      supports: {
        single: { ...(supports.single as Vec) },
        left: { ...(supports.left as Vec) },
        right: { ...(supports.right as Vec) },
      },
      wire: { total, leftLen },
    };
    return { ok: true, state: out };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '文件校验失败。' };
  }
}

export function parseCaseText(text: string): { ok: true; state: CaseState } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'JSON 解析失败，文件可能已损坏。' };
  }
  return validateCase(raw);
}

/** 触发浏览器下载小文件。 */
export function downloadCaseFile(state: CaseState, filename?: string): void {
  const text = serializeCase(state);
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  a.href = url;
  a.download = filename ?? `hangframe-case-${stamp}${FILE_EXT}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** 读取用户选择的文件为文本。 */
export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败。'));
    reader.readAsText(file);
  });
}
