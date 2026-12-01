<script setup lang="ts">
import { state } from '../store/workspace'
import { LINES, RULE_TEXT, DAILY_CAP, TRANSFER_WINDOW_SEC, TRANSFER_REDUCTION, MAX_ORDINARY_INTERVENING } from '../data/lines'
import { formatElapsed, money } from '../engine/time'
</script>

<template>
  <div class="modal-mask" @click.self="state.showRules = false">
    <div class="modal rules-modal" role="dialog" aria-modal="true">
      <div class="modal-head">
        <span style="font-size:20px">📖</span>
        <h3>青岚市公交计费规则（活动虚构版）</h3>
        <span style="flex:1" />
        <button class="btn btn-ghost btn-icon" @click="state.showRules = false">✕</button>
      </div>
      <div class="rules-body">
        <div class="rule-block">
          <h4>🚏 内置线路与价格（全部虚构）</h4>
          <div v-for="l in LINES" :key="l.id" style="margin-bottom:12px">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
              <span class="line-chip" :style="{ background: l.accent }">{{ l.code }}</span>
              <strong>{{ l.fullName }}</strong>
              <span class="badge" :class="l.participatesTransfer ? 'badge-blue' : 'badge-gray'">
                {{ l.participatesTransfer ? '参与换乘优惠' : '普通线 · 不参与优惠' }}
              </span>
            </div>
            <p class="small">{{ l.ruleNote }}</p>
            <table class="fare-table-demo">
              <thead>
                <tr>
                  <th v-for="s in l.stops" :key="s.id">{{ s.name }}<span v-if="l.fareMode==='zone'" class="muted">（{{ s.zone }}区）</span></th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td :colspan="l.stops.length" class="small muted">
                    {{ l.fareMode === 'flat' ? `一票制：任意区间每程 ¥${money(l.flatFare ?? 0)}` : `分区票价：同区 ¥2；跨 1 区 ¥3；跨 2 区 ¥5（按上车站与下车站分区编号差查表）` }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="rule-block">
          <h4>🔁 {{ RULE_TEXT.transferClauseId }} · {{ RULE_TEXT.transferTitle }}</h4>
          <p>{{ RULE_TEXT.transferRule }}</p>
          <p style="margin-top:8px">{{ RULE_TEXT.chainRule }}</p>
          <ul>
            <li>计时起点是<strong>上一优惠程的实际下车时间</strong>（补录/更正后的时间会立即参与重算），不是上车时间，也不是账单扣款时间。</li>
            <li>边界按包含整点处理：间隔 = {{ formatElapsed(TRANSFER_WINDOW_SEC) }} 时条件 <span class="kbd">Δt ≤ 60分00秒</span> 成立；60分01秒不成立。样例「换乘卡点」场景里两笔相邻行程分别演示。</li>
            <li>减免额固定 ¥{{ money(TRANSFER_REDUCTION) }}，优惠后票价不足时按 0 元计；每程最多一次换乘优惠。</li>
            <li>中间普通线名额：两程优惠线之间最多 {{ MAX_ORDINARY_INTERVENING }} 程 303 路；超过则优惠链判定不通过（引擎与测试均覆盖）。</li>
          </ul>
        </div>

        <div class="rule-block">
          <h4>🏁 {{ RULE_TEXT.capClauseId }} · 单日封顶 ¥{{ money(DAILY_CAP) }}</h4>
          <p>{{ RULE_TEXT.capRule }}</p>
          <p style="margin-top:8px">{{ RULE_TEXT.midnightRule }}</p>
          <ul>
            <li>封顶在换乘优惠之后计算：先减换乘，再按当日已计实付判断差额。</li>
            <li>触顶那一程的「封顶调减」为负数，应收 = 上限 − 当日此前已计；之后行程应收 ¥0。</li>
            <li>「封顶与跨午夜」场景中，23:47→00:12 的行程归 11-19 日并只收 ¥3 差额；00:31 的新行程归 11-20 日，封顶重新累计。</li>
          </ul>
        </div>

        <div class="rule-block">
          <h4>🧩 配对、待处理与防重复</h4>
          <p>{{ RULE_TEXT.pairingRule }}</p>
          <p style="margin-top:8px">{{ RULE_TEXT.duplicateRule }}</p>
          <ul>
            <li>同一时刻的两条记录默认按录入顺序排列，可在时间线上用「提前/推后」手动改序，配对结果会即时重算。</li>
            <li>所有计算都是纯函数：修改草稿先出预览，应用后保留快照；撤销即恢复当时的记录与全部明细。</li>
            <li>本应用完全在浏览器本地运行，数据不离开本机；导出为 CSV（Excel 可直接打开）或 JSON。</li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</template>
