<script setup lang="ts">
// 当前内置案例的演示脚本卡；自定义目标时给出操作提示
import { computed } from 'vue'
import { state, actions } from '../state/store'
import { getPreset } from '../domain/presets'

const preset = computed(() => (state.activePresetId ? getPreset(state.activePresetId) : undefined))

const tagMeta = {
  unsat: { label: '无解案例', cls: 'tag-unsat' },
  unique: { label: '唯一案例', cls: 'tag-unique' },
  multiple: { label: '多解案例', cls: 'tag-multiple' },
} as const
</script>

<template>
  <section class="card guide-card">
    <template v-if="preset">
      <header class="gd-head">
        <span class="gd-tag" :class="tagMeta[preset.tag].cls">{{ tagMeta[preset.tag].label }}</span>
        <h2>{{ preset.name }}</h2>
        <button type="button" class="btn btn-ghost btn-sm" @click="actions.loadPreset(preset.id)">重新载入本案例</button>
      </header>
      <p class="gd-headline">{{ preset.headline }}</p>
      <p class="gd-story">{{ preset.story }}</p>
      <ol class="gd-script">
        <li v-for="(step, i) in preset.script" :key="i">{{ step }}</li>
      </ol>
    </template>
    <template v-else>
      <header class="gd-head">
        <span class="gd-tag tag-custom">自定义目标</span>
        <h2>自己填的目标</h2>
      </header>
      <p class="gd-story">
        在右侧任意视图卡片上切到「目标」图层并选「✏️ 填写」，点击格子即可绘制三张影子；
        也可以在左边摆好积木后点「用当前三视图填目标」。目标会自动保存到本机，重开页面后原样恢复。
      </p>
      <div class="gd-tips">
        <p>· 绿色＝目标与实际吻合；橙色＝台面多出；蓝色斜纹＝目标要求但台面少了。</p>
        <p>· 点任意图格（🔍 定位工具）会在 3D 与台面上描出投影线，旋转视角后指向不变。</p>
        <p>· 改图后求解自动进行；快速连续修改时，只有最新目标的判定会生效。</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.guide-card {
  padding: 14px 16px;
}
.gd-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.gd-head h2 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 800;
  color: #0f172a;
}
.gd-tag {
  font-size: 11px;
  font-weight: 800;
  color: #fff;
  border-radius: 999px;
  padding: 3px 10px;
}
.tag-unsat { background: #dc2626; }
.tag-unique { background: #16a34a; }
.tag-multiple { background: #d97706; }
.tag-custom { background: #4f46e5; }
.gd-headline {
  margin: 9px 0 4px;
  font-size: 13.5px;
  font-weight: 800;
  color: #334155;
}
.gd-story {
  margin: 4px 0 8px;
  font-size: 12.5px;
  line-height: 1.7;
  color: #64748b;
}
.gd-script {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.gd-script li {
  font-size: 12.5px;
  line-height: 1.65;
  color: #475569;
}
.gd-tips {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.gd-tips p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: #475569;
}
.btn-sm {
  padding: 5px 10px;
  font-size: 12px;
  margin-left: auto;
}
</style>
