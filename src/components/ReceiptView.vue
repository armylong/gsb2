<script setup lang="ts">
import { computed, ref } from 'vue'
import { fmt } from '../calc'
import type { Receipt } from '../types'

const props = defineProps<{ receipt: Receipt }>()

const picked = ref<Set<string>>(new Set())

const refundableUnits = computed(() => props.receipt.units.filter((u) => !u.refunded))
const pickedAmount = computed(() =>
  props.receipt.units
    .filter((u) => picked.value.has(u.key) && !u.refunded)
    .reduce((s, u) => s + u.payCents, 0),
)
const refundedTotal = computed(() =>
  props.receipt.refunds.reduce((s, r) => s + r.amountCents, 0),
)
const remainingTotal = computed(() =>
  refundableUnits.value.reduce((s, u) => s + u.payCents, 0),
)

function toggle(key: string) {
  const s = new Set(picked.value)
  if (s.has(key)) s.delete(key)
  else s.add(key)
  picked.value = s
}

function doRefund() {
  const keys = [...picked.value].filter((k) =>
    props.receipt.units.some((u) => u.key === k && !u.refunded),
  )
  if (!keys.length) return
  const amount = props.receipt.units
    .filter((u) => keys.includes(u.key))
    .reduce((s, u) => s + u.payCents, 0)
  for (const u of props.receipt.units) {
    if (keys.includes(u.key)) u.refunded = true
  }
  props.receipt.refunds.push({
    id: `F${Date.now()}-${props.receipt.refunds.length + 1}`,
    seq: props.receipt.refunds.length + 1,
    createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    unitKeys: keys,
    amountCents: amount,
  })
  picked.value = new Set()
}

function unitLabel(key: string) {
  const u = props.receipt.units.find((x) => x.key === key)
  return u ? `${u.name} 第${u.unitIndex}件` : key
}
</script>

<template>
  <div class="receipt-box">
    <div class="cols">
      <div>
        <h3>小票 #{{ receipt.seq }} <small>{{ receipt.createdAt }} · {{ receipt.activityName }}</small></h3>
        <table class="tbl mono">
          <thead>
            <tr><th>商品</th><th>单价</th><th>数量</th><th>行金额</th></tr>
          </thead>
          <tbody>
            <tr v-for="l in receipt.lines" :key="l.productId">
              <td>{{ l.name }}</td>
              <td>{{ fmt(l.priceCents) }}</td>
              <td>{{ l.qty }}</td>
              <td>{{ fmt(l.priceCents * l.qty) }}</td>
            </tr>
          </tbody>
        </table>
        <table class="tbl mono">
          <tbody>
            <tr><td>商品合计</td><td>{{ fmt(receipt.subtotalCents) }}</td></tr>
            <tr v-for="r in receipt.appliedRules" :key="r.id">
              <td>优惠: {{ r.name }}</td><td>-{{ fmt(r.offCents) }}</td>
            </tr>
            <tr><td>优惠合计</td><td>-{{ fmt(receipt.discountCents) }}</td></tr>
            <tr class="total"><td>实付</td><td>{{ fmt(receipt.payCents) }}</td></tr>
          </tbody>
        </table>
      </div>

      <div>
        <h3>单件分摊 (退款依据)</h3>
        <table class="tbl mono">
          <thead>
            <tr><th></th><th>单件</th><th>金额</th><th>分摊优惠</th><th>实付</th><th>状态</th></tr>
          </thead>
          <tbody>
            <tr v-for="u in receipt.units" :key="u.key" :class="{ refunded: u.refunded }">
              <td>
                <input
                  type="checkbox"
                  :disabled="u.refunded"
                  :checked="picked.has(u.key)"
                  @change="toggle(u.key)"
                />
              </td>
              <td>{{ u.name }} 第{{ u.unitIndex }}件</td>
              <td>{{ fmt(u.amountCents) }}</td>
              <td>-{{ fmt(u.allocCents) }}</td>
              <td>{{ fmt(u.payCents) }}</td>
              <td>{{ u.refunded ? '已退' : '可退' }}</td>
            </tr>
          </tbody>
        </table>
        <div class="refund-bar">
          <span>选中 {{ picked.size }} 件, 应退 <b>{{ fmt(pickedAmount) }}</b></span>
          <button class="primary" :disabled="picked.size === 0" @click="doRefund">模拟退款</button>
        </div>
        <p class="note">
          退款只按这张小票结算时分好的单件实付计算, 不重新分摊; 同一件只能退一次。
          先退一件再退另一件, 与一次退两件的合计相同 (都是各单件实付之和)。
        </p>
      </div>
    </div>

    <div v-if="receipt.refunds.length" class="refunds">
      <h3>退款记录</h3>
      <table class="tbl mono">
        <thead>
          <tr><th>#</th><th>时间</th><th>退的单件</th><th>退款额</th></tr>
        </thead>
        <tbody>
          <tr v-for="f in receipt.refunds" :key="f.id">
            <td>{{ f.seq }}</td>
            <td>{{ f.createdAt }}</td>
            <td>{{ f.unitKeys.map(unitLabel).join('、') }}</td>
            <td>{{ fmt(f.amountCents) }}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr>
            <td colspan="3">已退合计 / 剩余可退</td>
            <td>{{ fmt(refundedTotal) }} / {{ fmt(remainingTotal) }}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  </div>
</template>

<style scoped>
.receipt-box { border-top: 1px dashed #d4d7db; padding-top: 10px; }
.cols { display: grid; grid-template-columns: 1fr 1.2fr; gap: 20px; }
@media (max-width: 900px) { .cols { grid-template-columns: 1fr; } }
h3 { font-size: 14px; margin: 6px 0; }
h3 small { color: #888; font-weight: normal; }
.tbl { border-collapse: collapse; width: 100%; margin: 6px 0; }
.tbl th, .tbl td { border: 1px solid #e3e5e8; padding: 4px 8px; font-size: 12.5px; text-align: left; }
.mono td, .mono th { font-family: ui-monospace, Menlo, monospace; }
.total td { font-weight: 700; background: #fafbfc; }
.refunded td { color: #9aa0a6; text-decoration: line-through; }
.refund-bar { display: flex; justify-content: space-between; align-items: center; margin: 8px 0; font-size: 13px; }
.note { font-size: 12px; color: #666; background: #fffbeb; border: 1px solid #fde68a; border-radius: 6px; padding: 8px 10px; }
.primary { background: #2563eb; color: #fff; border: 1px solid #2563eb; border-radius: 5px; padding: 5px 14px; cursor: pointer; }
.primary:disabled { opacity: 0.4; cursor: not-allowed; }
.refunds { margin-top: 10px; }
</style>
