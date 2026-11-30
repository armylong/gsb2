import { describe, expect, it } from 'vitest';
import { formV1, formV2 } from '../../src/engine/forms';
import {
  buildSchemaStamp,
  inapplicableFields,
  makeRuntime,
  type Scenario,
} from '../../src/state/scenario';

function baseScenario(extra: Partial<Scenario> = {}): Scenario {
  return {
    id: 'sc_test',
    name: '测试方案',
    createdAt: 0,
    updatedAt: 0,
    schemaStamp: buildSchemaStamp([formV1, formV2]),
    values: {},
    runtime: {
      [formV1.versionId]: makeRuntime(formV1),
      [formV2.versionId]: makeRuntime(formV2),
    },
    ...extra,
  };
}

describe('草稿升级：失效字段标记', () => {
  it('样例里已不存在于当前定义的字段被标记为不适用，且原值保留', () => {
    const scenario = baseScenario({
      values: {
        age: 20,
        // 模拟旧版草稿里有一个新版本已删除的字段
        legacyField: 'old-data',
        anotherGone: ['x'],
      },
    });

    const goneV1 = inapplicableFields(scenario, formV1);
    expect(goneV1).toContain('legacyField');
    expect(goneV1).toContain('anotherGone');
    expect(goneV1).not.toContain('age');

    // 样例值不被静默删除
    expect(scenario.values.legacyField).toBe('old-data');
  });

  it('结构戳只依赖字段 id 集合，label 改名不影响', () => {
    const stampA = buildSchemaStamp([formV1, formV2]);
    // 改 label 不改 id
    const renamedV2 = {
      ...formV2,
      fields: formV2.fields.map((f) => (f.id === 'age' ? { ...f, label: '完全不同的名字' } : f)),
    };
    expect(buildSchemaStamp([formV1, renamedV2])).toBe(stampA);

    const droppedV2 = {
      ...formV2,
      fields: formV2.fields.filter((f) => f.id !== 'budget'),
    };
    expect(buildSchemaStamp([formV1, droppedV2])).not.toBe(stampA);
  });
});
