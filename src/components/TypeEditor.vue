<template>
  <div
    v-for="t in types"
    :key="t.id"
    :class="['type-card', typeAffected(t.id) ? 'affected-card' : '']"
  >
    <div class="row">
      <label>名称</label>
      <input v-model="bind(t.id, 'name').value" @keyup.enter="commit(t)" />
      <button class="tiny danger" title="删除该类型" @click="removeType(t.id)">删</button>
    </div>
    <div class="row">
      <label>宽 mm</label>
      <input type="number" min="5" v-model.number="bind(t.id, 'w').value" @change="commit(t)" />
      <label>高 mm</label>
      <input type="number" min="5" v-model.number="bind(t.id, 'h').value" @change="commit(t)" />
    </div>
    <div class="row">
      <label>数量</label>
      <input type="number" min="1" v-model.number="bind(t.id, 'count').value" @change="commit(t)" />
    </div>
    <div class="row">
      <label>纹向</label>
      <label style="flex: 1; display: flex; align-items: center; gap: 6px; font-size: 12px">
        <input
          type="checkbox"
          style="width: auto"
          :checked="t.grained"
          @change="toggleGrain(t, ($event.target as HTMLInputElement).checked)"
        />
        有纹向（只能 0°/180° 放）
      </label>
    </div>
    <div v-if="typeAffected(t.id)" style="font-size: 11px; color: var(--warn)">
      ⚠ 该类型有 {{ typeAffected(t.id) }} 块牌受影响，见左下方列表
    </div>
  </div>
</template>

<script setup lang="ts">
import { reactive } from 'vue';
import type { PlaqueType } from '../types';
import { pieces, removeType, types, updateType } from '../store';

type Draft = { name: string; w: number; h: number; count: number };
const drafts = reactive<Record<string, Draft>>({});

function ensure(id: string): Draft {
  const t = types.find((x) => x.id === id);
  if (!drafts[id] && t) {
    drafts[id] = { name: t.name, w: t.w, h: t.h, count: t.count };
  }
  return drafts[id];
}

// 给模板用的可读写代理：直接写本地草稿
function bind(id: string, key: keyof Draft) {
  const d = ensure(id);
  return {
    get value() {
      return d[key];
    },
    set value(v: string | number) {
      (d[key] as string | number) = v;
    },
  };
}

// 失焦提交：保留现有布局，重新校验并标记受影响牌
function commit(t: PlaqueType): void {
  const d = ensure(t.id);
  d.w = Math.max(1, Number(d.w) || 1);
  d.h = Math.max(1, Number(d.h) || 1);
  d.count = Math.max(1, Math.round(Number(d.count) || 1));
  updateType(t.id, { name: d.name, w: d.w, h: d.h, count: d.count });
}

function toggleGrain(t: PlaqueType, grained: boolean): void {
  updateType(t.id, { grained });
}

function typeAffected(typeId: string): number {
  return pieces.filter((p) => p.affected && p.typeId === typeId).length;
}
</script>
