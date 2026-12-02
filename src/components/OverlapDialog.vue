<script setup lang="ts">
import { computed } from 'vue'
import { cancelOverlapDialog, confirmOverlapDialog, state } from '../store'

const dlg = computed(() => state.overlapDialog)
</script>

<template>
  <div v-if="dlg" class="overlay" @click.self="cancelOverlapDialog">
    <div class="modal" role="dialog" aria-modal="true" aria-label="标注重叠影响确认">
      <h2>新标注与已有标注重叠</h2>
      <p class="modal-sub">
        同一段文字上已有 {{ dlg.impacts.length }} 条标注会被影响。请确认影响范围；
        选择「改成新标法」后，旧标注会按下面的方式拆分或移除，整个操作可以撤销。
      </p>

      <div class="impact-box impact-new">
        <span class="diff-tag added" style="background:var(--brand-soft);color:var(--brand-dark)">新标注</span>
        <span class="impact-cover">「{{ dlg.draft.selected }}」</span>
        <span class="impact-reading">→ {{ dlg.reading }}</span>
      </div>

      <div v-for="(imp, i) in dlg.impacts" :key="imp.existing.id + i" class="impact-box">
        <div class="impact-row">
          <span class="diff-tag changed">影响 {{ i + 1 }}</span>
          <div>
            <div>
              旧标注 <span class="impact-cover">「{{ imp.existing.cover }}」</span>
              <span class="impact-reading">（{{ imp.existing.reading }}）</span>
              与新区间重叠 <b>{{ imp.overlapEnd - imp.overlapStart }}</b> 个码元
            </div>
            <div v-if="imp.fullyReplaced" class="impact-remove">
              ✕ 整条旧标注被新范围覆盖，将移除（读音：{{ imp.existing.reading }}）
            </div>
            <div v-else>
              <span class="impact-residual">旧标注未重叠的部分会保留为独立标注：</span>
              <span v-for="(r, j) in imp.residuals" :key="j" class="impact-residual" style="display:block;margin-top:2px">
                保留「{{ r.cover || '（空白片段）' }}」→ {{ r.reading }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-actions">
        <button class="btn" @click="cancelOverlapDialog">取消，回去调整</button>
        <button class="btn btn-primary" @click="confirmOverlapDialog">明确改成新标法</button>
      </div>
    </div>
  </div>
</template>
