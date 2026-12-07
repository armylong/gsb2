<script setup lang="ts">
import { reactive } from 'vue'
import { HAND_EXAMPLES, checkExample, type ExampleCheck } from '../physics/examples'
import { BOX_PRESETS } from '../physics/geometry'
import { actions } from '../store/lab'

const results = reactive<Record<string, ExampleCheck | null>>({
  [HAND_EXAMPLES[0].id]: null,
  [HAND_EXAMPLES[1].id]: null,
})

function loadAndCheck(exId: string): void {
  const ex = HAND_EXAMPLES.find((e) => e.id === exId)!
  actions.loadExample(ex)
  results[exId] = checkExample(ex)
}

function presetName(id: string): string {
  return BOX_PRESETS.find((p) => p.id === id)?.name ?? id
}
</script>

<template>
  <section class="card" aria-label="手算例题与容差核对">
    <div class="card-head">
      <h2 class="card-title"><span class="idx">5</span>两例可手算的特定角度（含容许误差）</h2>
    </div>

    <article v-for="ex in HAND_EXAMPLES" :key="ex.id" class="example-card">
      <h3 class="example-title">{{ ex.title }}</h3>
      <div class="example-meta">
        盒子：{{ presetName(ex.presetId) }} ｜ {{ ex.directionText }} ｜
        倒入 <b class="num">{{ ex.pourMl }} mL</b> ｜
        容许误差：读数 <b class="num">±{{ ex.tolCm }} cm</b>、体积 <b class="num">±{{ ex.tolMl }} mL</b>
      </div>

      <ul class="derivation">
        <li v-for="(line, i) in ex.derivation" :key="i">{{ line }}</li>
      </ul>

      <div class="example-actions">
        <button class="btn btn-primary btn-sm" @click="loadAndCheck(ex.id)">
          ✅ 载入此例到画布并自动核对
        </button>
        <button v-if="results[ex.id]" class="btn btn-ghost btn-sm" @click="results[ex.id] = null">
          清除核对结果
        </button>
      </div>

      <div v-if="results[ex.id]" class="check-rows">
        <div v-for="(row, i) in results[ex.id]!.rows" :key="i" class="check-row" :class="row.ok ? 'pass' : 'fail'">
          <span class="cr-label">{{ row.label }}</span>
          <span class="cr-vals">
            期望 {{ row.expected }} ｜ 实测 {{ row.actual }}
            <span style="color: var(--ink-3)">（{{ row.tolerance }}）</span>
          </span>
          <span class="cr-tag" :class="row.ok ? 'pass' : 'fail'">{{ row.ok ? '通过' : '超差' }}</span>
        </div>
        <div class="check-summary" :class="results[ex.id]!.pass ? 'pass' : 'fail'">
          {{ results[ex.id]!.pass ? '✓ 全部核对项在容许误差内，模型与手算一致' : '✗ 存在超差项，请检查' }}
        </div>
      </div>
    </article>
  </section>
</template>
