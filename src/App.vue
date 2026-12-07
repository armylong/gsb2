<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  allocateDiscount,
  evalAllRules,
  expandUnits,
  explainNotUsed,
  findBestPlan,
  fmt,
  subtotalOf,
} from './calc'
import { ACTIVITIES, PRODUCTS, SAMPLE_CARTS } from './data'
import type { CartLine, Receipt, RuleEval } from './types'
import ReceiptView from './components/ReceiptView.vue'

const activityId = ref(ACTIVITIES[0].id)
const sampleCartId = ref(SAMPLE_CARTS[0].id)
const lines = ref<CartLine[]>(structuredClone(SAMPLE_CARTS[0].lines))
const mode = ref<'auto' | 'manual'>('auto')
const manualSelected = ref<Set<string>>(new Set())
const addProductId = ref(PRODUCTS[0].id)

const receipts = ref<Receipt[]>([])
let receiptSeq = 0
const openReceiptId = ref<string | null>(null)

const activity = computed(() => ACTIVITIES.find((a) => a.id === activityId.value)!)
const rules = computed(() => [...activity.value.rules].sort((a, b) => a.order - b.order))

const units = computed(() => expandUnits(lines.value, PRODUCTS))
const subtotal = computed(() => subtotalOf(units.value))
const evals = computed(() => evalAllRules(rules.value, units.value, subtotal.value))
const bestPlan = computed(() => findBestPlan(evals.value, subtotal.value)!)

// 手工选择: 按指定顺序贪心生效, 未达标/被互斥排除的逐条给出原因
const manualResult = computed(() => {
  const applied: RuleEval[] = []
  const statuses = new Map<string, { status: 'applied' | 'ineligible' | 'excluded'; note: string }>()
  const usedGroups = new Set<string>()
  for (const ev of evals.value) {
    if (!manualSelected.value.has(ev.rule.id)) continue
    if (!ev.eligible) {
      statuses.set(ev.rule.id, { status: 'ineligible', note: ev.reason })
      continue
    }
    if (usedGroups.has(ev.rule.mutexGroup)) {
      const keeper = applied.find((a) => a.rule.mutexGroup === ev.rule.mutexGroup)!
      statuses.set(ev.rule.id, {
        status: 'excluded',
        note: `被「${keeper.rule.name}」排除: 同属互斥组「${ev.rule.mutexGroup}」, 一单只能用一条, 按指定顺序保留序号靠前者`,
      })
      continue
    }
    usedGroups.add(ev.rule.mutexGroup)
    applied.push(ev)
    statuses.set(ev.rule.id, { status: 'applied', note: '已生效' })
  }
  const rawDiscount = applied.reduce((s, a) => s + a.rule.offCents, 0)
  const discountCents = Math.min(rawDiscount, subtotal.value)
  return {
    applied,
    statuses,
    plan: {
      ruleIds: applied.map((a) => a.rule.id),
      discountCents,
      payCents: subtotal.value - discountCents,
    },
  }
})

const activePlan = computed(() => (mode.value === 'auto' ? bestPlan.value : manualResult.value.plan))
const activeEvals = computed(() => {
  const ids = new Set(activePlan.value.ruleIds)
  return evals.value.filter((e) => ids.has(e.rule.id))
})

// 参与分摊的单件 = 被任一已生效规则覆盖的单件
const participating = computed(() => {
  const set = new Set<string>()
  for (const ev of activeEvals.value) for (const k of ev.participantKeys) set.add(k)
  return set
})

const alloc = computed(() =>
  allocateDiscount(units.value, participating.value, activePlan.value.discountCents),
)

const unitRows = computed(() =>
  units.value.map((u) => {
    const a = alloc.value[u.key] ?? 0
    return { ...u, allocCents: a, payCents: u.amountCents - a, participating: participating.value.has(u.key) }
  }),
)

// 对账: 行金额合计 / 分摊合计 / 单件实付合计 必须与小票三部分一致
const recon = computed(() => {
  const sumUnits = unitRows.value.reduce((s, u) => s + u.amountCents, 0)
  const sumAlloc = unitRows.value.reduce((s, u) => s + u.allocCents, 0)
  const sumPay = unitRows.value.reduce((s, u) => s + u.payCents, 0)
  return {
    sumUnits,
    sumAlloc,
    sumPay,
    okUnits: sumUnits === subtotal.value,
    okAlloc: sumAlloc === activePlan.value.discountCents,
    okPay: sumPay === activePlan.value.payCents,
    noNegative: unitRows.value.every((u) => u.payCents >= 0),
  }
})

const notUsedExplanations = computed(() =>
  evals.value
    .filter((e) => !bestPlan.value.ruleIds.includes(e.rule.id))
    .map((e) => ({ rule: e.rule, text: explainNotUsed(e, bestPlan.value, evals.value, subtotal.value) })),
)

function loadSample() {
  const s = SAMPLE_CARTS.find((c) => c.id === sampleCartId.value)!
  lines.value = structuredClone(s.lines)
}

function changeQty(idx: number, delta: number) {
  const l = lines.value[idx]
  if (!l) return
  l.qty = Math.max(0, Math.min(99, l.qty + delta))
}

function addLine() {
  const existing = lines.value.find((l) => l.productId === addProductId.value)
  if (existing) existing.qty += 1
  else lines.value.push({ productId: addProductId.value, qty: 1 })
}

function productOf(id: string) {
  return PRODUCTS.find((p) => p.id === id)!
}

function toggleManual(id: string) {
  const s = new Set(manualSelected.value)
  if (s.has(id)) s.delete(id)
  else s.add(id)
  manualSelected.value = s
}

function useBestPlan() {
  manualSelected.value = new Set(bestPlan.value.ruleIds)
}

function confirmReceipt() {
  if (units.value.length === 0) return
  receiptSeq += 1
  const receipt: Receipt = {
    id: `R${Date.now()}-${receiptSeq}`,
    seq: receiptSeq,
    createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    activityName: activity.value.name,
    lines: lines.value
      .filter((l) => l.qty > 0)
      .map((l) => {
        const p = productOf(l.productId)
        return { productId: p.id, name: p.name, priceCents: p.priceCents, qty: l.qty }
      }),
    units: unitRows.value.map((u) => ({
      key: u.key,
      name: u.name,
      unitIndex: u.unitIndex,
      amountCents: u.amountCents,
      allocCents: u.allocCents,
      payCents: u.payCents,
      refunded: false,
    })),
    appliedRules: structuredClone(
      rules.value.filter((r) => activePlan.value.ruleIds.includes(r.id)),
    ),
    subtotalCents: subtotal.value,
    discountCents: activePlan.value.discountCents,
    payCents: activePlan.value.payCents,
    refunds: [],
  }
  receipts.value.unshift(receipt)
  openReceiptId.value = receipt.id
}

const openReceipt = computed(() => receipts.value.find((r) => r.id === openReceiptId.value) ?? null)
</script>

<template>
  <div class="page">
    <h1>小票优惠计算练习 <small>文创店新人培训 · 数据全部为虚构</small></h1>

    <section class="card">
      <h2>1. 待结算清单</h2>
      <div class="row">
        <label>活动
          <select v-model="activityId">
            <option v-for="a in ACTIVITIES" :key="a.id" :value="a.id">{{ a.name }}</option>
          </select>
        </label>
        <label>样例清单
          <select v-model="sampleCartId" @change="loadSample">
            <option v-for="c in SAMPLE_CARTS" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </label>
        <label>添加商品
          <select v-model="addProductId">
            <option v-for="p in PRODUCTS" :key="p.id" :value="p.id">
              {{ p.name }} ({{ p.category }} · {{ fmt(p.priceCents) }})
            </option>
          </select>
        </label>
        <button @click="addLine">加入清单</button>
      </div>
      <table class="tbl">
        <thead>
          <tr><th>商品</th><th>品类</th><th>单价</th><th>数量</th><th>行金额</th></tr>
        </thead>
        <tbody>
          <tr v-for="(l, i) in lines" :key="l.productId">
            <td>{{ productOf(l.productId).name }}</td>
            <td>{{ productOf(l.productId).category }}</td>
            <td>{{ fmt(productOf(l.productId).priceCents) }}</td>
            <td>
              <button class="qty" @click="changeQty(i, -1)">−</button>
              <b>{{ l.qty }}</b>
              <button class="qty" @click="changeQty(i, 1)">＋</button>
            </td>
            <td>{{ fmt(productOf(l.productId).priceCents * l.qty) }}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr><td colspan="4">商品合计</td><td><b>{{ fmt(subtotal) }}</b></td></tr>
        </tfoot>
      </table>
    </section>

    <section class="card">
      <h2>2. 优惠规则 ({{ activity.name }})</h2>
      <div class="row">
        <label><input type="radio" value="auto" v-model="mode" /> 自动最优 (实付最低)</label>
        <label><input type="radio" value="manual" v-model="mode" /> 手工选择</label>
        <button v-if="mode === 'manual'" @click="useBestPlan">一键选成最优组合</button>
      </div>
      <table class="tbl">
        <thead>
          <tr><th v-if="mode === 'manual'"></th><th>顺序</th><th>规则</th><th>说明</th><th>互斥组</th><th>进度</th><th>状态</th></tr>
        </thead>
        <tbody>
          <tr v-for="ev in evals" :key="ev.rule.id" :class="{ dim: !ev.eligible }">
            <td v-if="mode === 'manual'">
              <input
                type="checkbox"
                :checked="manualSelected.has(ev.rule.id)"
                @change="toggleManual(ev.rule.id)"
              />
            </td>
            <td>{{ ev.rule.order }}</td>
            <td>{{ ev.rule.name }}</td>
            <td class="desc">{{ ev.rule.desc }}</td>
            <td>{{ ev.rule.mutexGroup }}</td>
            <td>{{ ev.progress }}</td>
            <td>
              <template v-if="mode === 'auto'">
                <span v-if="bestPlan.ruleIds.includes(ev.rule.id)" class="ok">✔ 最优方案采用</span>
                <span v-else-if="!ev.eligible" class="bad">✘ {{ ev.reason }}</span>
                <span v-else class="warn">✘ 未采用 (见下方解释)</span>
              </template>
              <template v-else>
                <span v-if="!manualSelected.has(ev.rule.id)" class="dim">未勾选</span>
                <span v-else-if="manualResult.statuses.get(ev.rule.id)?.status === 'applied'" class="ok">✔ 已生效</span>
                <span v-else class="bad">✘ {{ manualResult.statuses.get(ev.rule.id)?.note }}</span>
              </template>
            </td>
          </tr>
        </tbody>
      </table>

      <div class="compare">
        <div>
          <b>当前方案实付: {{ fmt(activePlan.payCents) }}</b>
          (优惠 {{ fmt(activePlan.discountCents) }}:
          <span v-if="activeEvals.length">{{ activeEvals.map((e) => e.rule.name).join(' + ') }}</span>
          <span v-else>无</span>)
        </div>
        <div v-if="mode === 'manual'">
          最优方案实付: <b>{{ fmt(bestPlan.payCents) }}</b>
          <template v-if="activePlan.payCents > bestPlan.payCents">
            , 手选比最优 <span class="bad">贵 {{ fmt(activePlan.payCents - bestPlan.payCents) }}</span>
          </template>
          <template v-else> , 手选已是最优</template>
        </div>
      </div>

      <details v-if="notUsedExplanations.length" class="why" open>
        <summary>为什么这些规则没进最优方案?</summary>
        <ul>
          <li v-for="x in notUsedExplanations" :key="x.rule.id">
            <b>{{ x.rule.name }}</b> (减 {{ fmt(x.rule.offCents) }}): {{ x.text }}
          </li>
        </ul>
      </details>
    </section>

    <section class="card">
      <h2>3. 小票预览 (按单件分摊)</h2>
      <p class="note">
        分摊规则: 整单优惠按参与单件的金额比例分摊; 分不平的尾数按固定顺序归位 ——
        <b>按小票行从上到下、同一行内从第 1 件到最后一件, 每件依次补 1 分</b>。
        不参与任何已生效规则的单件不分摊; 单件实付不会为负。
      </p>
      <table class="tbl receipt">
        <thead>
          <tr><th>单件</th><th>金额</th><th>参与分摊</th><th>分摊优惠</th><th>单件实付</th></tr>
        </thead>
        <tbody>
          <tr v-for="u in unitRows" :key="u.key">
            <td>{{ u.name }}<span v-if="units.filter(x => x.productId === u.productId).length > 1"> 第 {{ u.unitIndex }} 件</span></td>
            <td>{{ fmt(u.amountCents) }}</td>
            <td>{{ u.participating ? '是' : '否' }}</td>
            <td>-{{ fmt(u.allocCents) }}</td>
            <td>{{ fmt(u.payCents) }}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr><td>合计</td><td>{{ fmt(recon.sumUnits) }}</td><td></td><td>-{{ fmt(recon.sumAlloc) }}</td><td>{{ fmt(recon.sumPay) }}</td></tr>
        </tfoot>
      </table>
      <div class="recon">
        <span :class="recon.okUnits ? 'ok' : 'bad'">行金额合计 {{ fmt(recon.sumUnits) }} {{ recon.okUnits ? '=' : '≠' }} 商品合计 {{ fmt(subtotal) }}</span>
        <span :class="recon.okAlloc ? 'ok' : 'bad'">分摊合计 {{ fmt(recon.sumAlloc) }} {{ recon.okAlloc ? '=' : '≠' }} 优惠合计 {{ fmt(activePlan.discountCents) }}</span>
        <span :class="recon.okPay ? 'ok' : 'bad'">单件实付合计 {{ fmt(recon.sumPay) }} {{ recon.okPay ? '=' : '≠' }} 整单实付 {{ fmt(activePlan.payCents) }}</span>
        <span :class="recon.noNegative ? 'ok' : 'bad'">{{ recon.noNegative ? '无负实付' : '存在负实付!' }}</span>
      </div>
      <button class="primary" :disabled="units.length === 0" @click="confirmReceipt">确认开具练习小票</button>
    </section>

    <section class="card" v-if="receipts.length">
      <h2>4. 已确认的练习小票 (快照, 不受清单/活动修改影响)</h2>
      <div class="row">
        <button
          v-for="r in receipts"
          :key="r.id"
          :class="{ active: openReceiptId === r.id }"
          @click="openReceiptId = r.id"
        >
          小票 #{{ r.seq }} · {{ r.activityName }} · 实付 {{ fmt(r.payCents) }}
          <template v-if="r.refunds.length"> · 已退 {{ fmt(r.refunds.reduce((s, f) => s + f.amountCents, 0)) }}</template>
        </button>
      </div>
      <ReceiptView v-if="openReceipt" :key="openReceipt.id" :receipt="openReceipt" />
    </section>
  </div>
</template>

<style>
body { font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif; background: #f4f5f7; margin: 0; }
.page { max-width: 1080px; margin: 0 auto; padding: 16px; }
h1 { font-size: 20px; }
h1 small { font-weight: normal; color: #888; font-size: 13px; }
h2 { font-size: 16px; margin: 4px 0 10px; }
.card { background: #fff; border: 1px solid #e3e5e8; border-radius: 8px; padding: 14px 16px; margin-bottom: 14px; }
.row { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; }
.tbl { border-collapse: collapse; width: 100%; margin: 6px 0; }
.tbl th, .tbl td { border: 1px solid #e3e5e8; padding: 5px 8px; font-size: 13px; text-align: left; }
.tbl tfoot td { background: #fafbfc; font-weight: 600; }
.tbl.receipt td, .tbl.receipt th { font-family: ui-monospace, Menlo, monospace; }
.desc { color: #666; font-size: 12px; }
.qty { width: 22px; }
button { cursor: pointer; border: 1px solid #c9ccd1; background: #fff; border-radius: 5px; padding: 4px 10px; font-size: 13px; }
button.active { background: #2563eb; color: #fff; border-color: #2563eb; }
button.primary { background: #2563eb; color: #fff; border-color: #2563eb; padding: 7px 18px; font-size: 14px; }
button:disabled { opacity: 0.4; cursor: not-allowed; }
.ok { color: #15803d; }
.bad { color: #b91c1c; }
.warn { color: #b45309; }
.dim { color: #9aa0a6; }
tr.dim td { color: #9aa0a6; }
.note { font-size: 12px; color: #666; background: #fffbeb; border: 1px solid #fde68a; border-radius: 6px; padding: 8px 10px; }
.compare { display: flex; gap: 24px; margin: 8px 0; font-size: 14px; flex-wrap: wrap; }
.why { font-size: 13px; margin-top: 6px; }
.why summary { cursor: pointer; font-weight: 600; }
.recon { display: flex; gap: 18px; flex-wrap: wrap; font-size: 13px; margin: 8px 0 12px; }
select { padding: 3px 6px; }
</style>
