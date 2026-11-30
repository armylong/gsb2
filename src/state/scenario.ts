import type { FieldValue, FormDefinition } from '../engine/types';
import type { HiddenPolicyEvent } from '../engine/lifecycle';

const STORAGE_KEY = 'form-rule-diff:scenarios:v1';
const ACTIVE_KEY = 'form-rule-diff:active:v1';

/** 单版本运行态：当前分段、生效值（含隐藏策略处理结果）、生命周期事件流水 */
export interface VersionRuntime {
  section: number;
  values: Record<string, FieldValue>;
  events: HiddenPolicyEvent[];
}

export interface Scenario {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** 创建时的表单结构戳，用于草稿升级后标记失效字段 */
  schemaStamp: string;
  /** 同一组输入（按稳定字段 id），同时带入两版 */
  values: Record<string, FieldValue>;
  /** 各版本独立运行态（隐藏保留/清空是版本相关的） */
  runtime: Record<string, VersionRuntime>;
}

export interface PersistedState {
  scenarios: Scenario[];
  activeId: string | null;
}

/** 结构戳：两表所有字段 id + 版本号；定义变化即变化 */
export function buildSchemaStamp(forms: FormDefinition[]): string {
  const sig = forms
    .map((f) => `${f.versionId}:${f.fields.map((x) => x.id).sort().join(',')}`)
    .join('|');
  let h = 0;
  for (let i = 0; i < sig.length; i += 1) {
    h = (h * 31 + sig.charCodeAt(i)) | 0;
  }
  return `s${(h >>> 0).toString(36)}`;
}

export function makeRuntime(form: FormDefinition): VersionRuntime {
  return {
    section: 1,
    values: Object.fromEntries(form.fields.map((f) => [f.id, structuredClone(f.defaultValue)])),
    events: [],
  };
}

export function loadState(): PersistedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedState;
    if (!Array.isArray(parsed.scenarios)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveState(state: PersistedState): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (state.activeId) localStorage.setItem(ACTIVE_KEY, state.activeId);
}

export function loadActiveId(): string | null {
  return localStorage.getItem(ACTIVE_KEY);
}

/**
 * 草稿升级检查：方案里存过、但当前某版本已不存在的字段 => 该版本下不适用。
 * 已有样例值保留，不做静默删除。
 */
export function inapplicableFields(scenario: Scenario, form: FormDefinition): string[] {
  const liveIds = new Set(form.fields.map((f) => f.id));
  return Object.keys(scenario.values).filter((id) => !liveIds.has(id));
}

export function newScenarioId(): string {
  return `sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
