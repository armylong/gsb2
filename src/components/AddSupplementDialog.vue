<script setup lang="ts">
import { computed, ref } from 'vue'
import { store, type AddTarget } from '../store/review'
import { SUPPLEMENT_SOURCES } from '../types'
import type { SupplementValidation } from '../types'
import { validateSupplement } from '../engine/timing'
import Icon from './Icon.vue'

const props = defineProps<{ target: AddTarget }>()
const session = store.sessions[props.target.raceId]
const race = session.race

const initialCp =
  props.target.cpId ??
  store.resolution(session, props.target.lane).slots.find((s) => !s.signal)?.checkpoint.id ??
  race.checkpoints[0].id

const cpId = ref<string>(initialCp)
const timeText = ref<string>('')
const reason = ref<string>('')
const source = ref<string>(SUPPLEMENT_SOURCES[0])

// 模拟的人工手记建议（R2 1道终点）：打开即预填，计时员可改
const suggested = race.suggestedSupplement
if (
  suggested &&
  suggested.lane === props.target.lane &&
  (props.target.cpId === null || props.target.cpId === suggested.checkpointId)
) {
  cpId.value = suggested.checkpointId
  timeText.value = String(suggested.t)
  reason.value = suggested.reason
  source.value = suggested.source
}

const parsedT = computed<number | null>(() => {
  const t = Number(timeText.value)
  return timeText.value.trim() !== '' && Number.isFinite(t) ? t : null
})

const check = computed<SupplementValidation | null>(() => {
  if (parsedT.value === null) return null
  return validateSupplement(race, props.target.lane, parsedT.value, cpId.value, store.views(session), session.data)
})

const reasonTemplates = [
  '终点触板主机漏采，计时员现场目视确认',
  '触板信号异常缺失，依据视频回放补登',
  '备用触板记录到本次触板时间',
  '裁判长现场记录，与计时员复核一致',
]

const formInvalid = computed(
  () =>
    parsedT.value === null ||
    !check.value?.ok ||
    reason.value.trim() === '' ||
    source.value.trim() === '',
)

function submit() {
  if (formInvalid.value || parsedT.value === null) return
  const result = store.addSupplement(props.target.raceId, {
    lane: props.target.lane,
    checkpointId: cpId.value,
    t: parsedT.value,
    reason: reason.value,
    source: source.value,
  })
  if (result.ok) store.closeAdd()
}

function fillExample(t: string) {
  timeText.value = t
}
</script>

<template>
  <div class="overlay-backdrop center" @click.self="store.closeAdd()">
    <div class="modal" role="dialog" aria-modal="true" aria-label="补登信号">
      <header class="overlay-head">
        <div>
          <h3>补登一次触板信号</h3>
          <div class="oh-sub">
            {{ race.name }} · 第 {{ target.lane }} 泳道 · 每次补登都会记录原因与来源，并进入操作日志与导出对账
          </div>
        </div>
        <button class="btn icon-btn overlay-close" aria-label="关闭" @click="store.closeAdd()">
          <Icon name="close" :size="18" />
        </button>
      </header>

      <div class="overlay-body">
        <div class="form-field">
          <label>补登对应趟次 <span class="req">*</span></label>
          <select v-model="cpId" class="form-select">
            <option v-for="cp in race.checkpoints" :key="cp.id" :value="cp.id">
              {{ cp.label }}（{{ cp.distanceM }}m 处）
              {{ store.resolution(session, target.lane).slots.find((s) => s.checkpoint.id === cp.id)?.signal ? '· 已有采用信号' : '· 缺失' }}
            </option>
          </select>
        </div>

        <div class="form-field">
          <label>比赛时间（秒，相对发令枪 t=0） <span class="req">*</span></label>
          <input
            v-model="timeText"
            class="form-input mono"
            inputmode="decimal"
            placeholder="例如 58.760"
            @keyup.enter="submit"
          />
          <div class="quick-links">
            <button type="button" class="quick-link" @click="fillExample('-0.2')">试试：早于出发 -0.200</button>
            <button type="button" class="quick-link" @click="fillExample('25')">试试：与折返倒置 25.000</button>
            <button
              v-if="suggested && suggested.lane === target.lane"
              type="button"
              class="quick-link"
              @click="fillExample(String(suggested.t)); reason = suggested.reason; source = suggested.source; cpId = suggested.checkpointId"
            >
              填入手记建议 {{ suggested.t.toFixed(3) }}
            </button>
          </div>
          <div v-if="check && !check.ok" class="form-error">
            <Icon name="alert" :size="14" />
            <span>
              <template v-for="(e, i) in check.errors" :key="i">{{ e }}<br v-if="i < check.errors.length - 1" /></template>
              无法采用，请修改时间后再提交。
            </span>
          </div>
          <div v-else-if="check && check.warnings.length" class="form-warn">
            <Icon name="info" :size="14" />
            <span>{{ check.warnings.join('；') }}</span>
          </div>
          <div v-else-if="check?.ok" class="form-warn" style="color: var(--ok)">
            <Icon name="check-circle" :size="14" />
            <span>时间顺序合法：{{ check.prevLabel ? `晚于「${check.prevLabel}」${check.prevT?.toFixed(3)}` : '位于出发之后' }}<template v-if="check.nextLabel">，早于「{{ check.nextLabel }}」{{ check.nextT?.toFixed(3) }}</template>。</span>
          </div>
        </div>

        <div class="form-field">
          <label>补登原因 <span class="req">*</span></label>
          <div class="reason-chips">
            <button
              v-for="tpl in reasonTemplates"
              :key="tpl"
              type="button"
              class="reason-chip"
              @click="reason = tpl"
            >
              {{ tpl.length > 16 ? tpl.slice(0, 16) + '…' : tpl }}
            </button>
          </div>
          <textarea v-model="reason" class="form-textarea" placeholder="说明漏采/补登的具体情况，例如：终点触板主机未采集，计时员手记 58.760，与视频一致"></textarea>
        </div>

        <div class="form-field">
          <label>来源标记 <span class="req">*</span></label>
          <div class="source-grid">
            <button
              v-for="src in SUPPLEMENT_SOURCES"
              :key="src"
              type="button"
              class="source-opt"
              :class="{ selected: source === src }"
              @click="source = src"
            >
              {{ src }}
            </button>
          </div>
        </div>
      </div>

      <footer class="overlay-foot">
        <button class="btn" @click="store.closeAdd()">取消</button>
        <button class="btn btn-primary" :disabled="formInvalid" @click="submit">
          <Icon name="plus" :size="15" /> 登记并采用补登
        </button>
      </footer>
    </div>
  </div>
</template>
