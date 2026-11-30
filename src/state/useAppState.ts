import { useCallback, useEffect, useMemo, useState } from 'react';
import { builtinForms } from '../engine/forms';
import { applyHiddenValuePolicy, type HiddenPolicyEvent } from '../engine/lifecycle';
import type { FieldValue } from '../engine/types';
import {
  buildSchemaStamp,
  inapplicableFields,
  loadActiveId,
  loadState,
  makeRuntime,
  newScenarioId,
  saveState,
  type Scenario,
  type VersionRuntime,
} from './scenario';

const [formV1, formV2] = builtinForms;
const SCHEMA_STAMP = buildSchemaStamp(builtinForms);

function createScenario(name: string): Scenario {
  const id = newScenarioId();
  return {
    id,
    name,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    schemaStamp: SCHEMA_STAMP,
    values: {},
    runtime: {
      [formV1.versionId]: makeRuntime(formV1),
      [formV2.versionId]: makeRuntime(formV2),
    },
  };
}

function initialState(): { scenarios: Scenario[]; activeId: string } {
  const persisted = loadState();
  const savedActive = loadActiveId();
  if (persisted && persisted.scenarios.length > 0) {
    // 结构升级：保留已有样例，缺失的运行态补齐
    for (const sc of persisted.scenarios) {
      for (const form of builtinForms) {
        if (!sc.runtime[form.versionId]) sc.runtime[form.versionId] = makeRuntime(form);
      }
    }
    const active =
      persisted.scenarios.find((s) => s.id === savedActive) ?? persisted.scenarios[0];
    return { scenarios: persisted.scenarios, activeId: active.id };
  }
  const first = createScenario('方案 1');
  return { scenarios: [first], activeId: first.id };
}

export interface AppApi {
  scenarios: Scenario[];
  active: Scenario;
  activeId: string;
  selectScenario: (id: string) => void;
  addScenario: () => void;
  renameScenario: (id: string, name: string) => void;
  removeScenario: (id: string) => void;
  /** 编辑共享输入：同步两版运行态并应用各自的隐藏值策略 */
  editSharedValue: (fieldId: string, value: FieldValue) => void;
  /** 直接编辑某版本运行态（用于分段返回后的再编辑模拟） */
  editRuntimeValue: (versionId: string, fieldId: string, value: FieldValue) => void;
  gotoSection: (versionId: string, section: number) => void;
  clearEvents: (versionId: string) => void;
  resetScenario: () => void;
  inapplicable: Record<string, string[]>;
}

export function useAppState(): AppApi {
  const [{ scenarios, activeId }, setState] = useState(initialState);

  const active = useMemo(
    () => scenarios.find((s) => s.id === activeId) ?? scenarios[0],
    [scenarios, activeId],
  );

  useEffect(() => {
    saveState({ scenarios, activeId });
  }, [scenarios, activeId]);

  const mutateActive = useCallback(
    (fn: (sc: Scenario) => Scenario) => {
      setState((prev) => ({
        ...prev,
        scenarios: prev.scenarios.map((s) =>
          s.id === prev.activeId ? { ...fn(s), updatedAt: Date.now() } : s,
        ),
      }));
    },
    [],
  );

  /** 把一次值变更补丁应用到某版本：运行态存储值为真源，套用隐藏值策略 */
  const applyToVersion = (
    runtime: VersionRuntime,
    form: (typeof builtinForms)[number],
    patch: Record<string, FieldValue>,
  ): VersionRuntime => {
    const { values: nextValues, events } = applyHiddenValuePolicy(form, runtime.values, patch);
    const newEvents: HiddenPolicyEvent[] = [...events, ...runtime.events].slice(0, 60);
    return { ...runtime, values: nextValues, events: newEvents };
  };

  const editSharedValue = useCallback(
    (fieldId: string, value: FieldValue) => {
      mutateActive((sc) => {
        const nextShared = { ...sc.values, [fieldId]: value };
        const runtime = { ...sc.runtime };
        for (const form of builtinForms) {
          runtime[form.versionId] = applyToVersion(runtime[form.versionId], form, {
            [fieldId]: value,
          });
        }
        return { ...sc, values: nextShared, runtime };
      });
    },
    [mutateActive],
  );

  const editRuntimeValue = useCallback(
    (versionId: string, fieldId: string, value: FieldValue) => {
      mutateActive((sc) => {
        const form = builtinForms.find((f) => f.versionId === versionId)!;
        const runtime = {
          ...sc.runtime,
          [versionId]: applyToVersion(sc.runtime[versionId], form, { [fieldId]: value }),
        };
        // 共享输入保持同源：同步回共享草稿（不再次触发策略）
        const values = { ...sc.values, [fieldId]: value };
        return { ...sc, runtime, values };
      });
    },
    [mutateActive],
  );

  const gotoSection = useCallback(
    (versionId: string, section: number) => {
      mutateActive((sc) => ({
        ...sc,
        runtime: {
          ...sc.runtime,
          [versionId]: { ...sc.runtime[versionId], section },
        },
      }));
    },
    [mutateActive],
  );

  const clearEvents = useCallback(
    (versionId: string) => {
      mutateActive((sc) => ({
        ...sc,
        runtime: { ...sc.runtime, [versionId]: { ...sc.runtime[versionId], events: [] } },
      }));
    },
    [mutateActive],
  );

  const selectScenario = useCallback((id: string) => {
    setState((prev) => ({ ...prev, activeId: id }));
  }, []);

  const addScenario = useCallback(() => {
    setState((prev) => {
      const sc = createScenario(`方案 ${prev.scenarios.length + 1}`);
      return { scenarios: [...prev.scenarios, sc], activeId: sc.id };
    });
  }, []);

  const renameScenario = useCallback(
    (id: string, name: string) => {
      setState((prev) => ({
        ...prev,
        scenarios: prev.scenarios.map((s) => (s.id === id ? { ...s, name } : s)),
      }));
    },
    [],
  );

  const removeScenario = useCallback((id: string) => {
    setState((prev) => {
      const rest = prev.scenarios.filter((s) => s.id !== id);
      if (rest.length === 0) {
        const fresh = createScenario('方案 1');
        return { scenarios: [fresh], activeId: fresh.id };
      }
      return {
        scenarios: rest,
        activeId: prev.activeId === id ? rest[0].id : prev.activeId,
      };
    });
  }, []);

  const resetScenario = useCallback(() => {
    mutateActive((sc) => ({
      ...sc,
      values: {},
      runtime: {
        [formV1.versionId]: makeRuntime(formV1),
        [formV2.versionId]: makeRuntime(formV2),
      },
    }));
  }, [mutateActive]);

  const inapplicable = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const form of builtinForms) {
      out[form.versionId] = inapplicableFields(active, form);
    }
    return out;
  }, [active]);

  return {
    scenarios,
    active,
    activeId,
    selectScenario,
    addScenario,
    renameScenario,
    removeScenario,
    editSharedValue,
    editRuntimeValue,
    gotoSection,
    clearEvents,
    resetScenario,
    inapplicable,
  };
}
