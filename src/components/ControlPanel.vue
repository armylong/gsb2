<script setup lang="ts">
/**
 * 左侧控制卡：原稿 + 帖式设置 + 合占类别 + 避头尾检查列表。
 * 所有改动直接写 store，排版 computed 即时重算。
 */
import {
  layout,
  openViolation,
  resetSettings,
  setMerge,
  state,
  toggleAutoFix,
} from '../store'
import SourceEditor from './SourceEditor.vue'
import TraceReadout from './TraceReadout.vue'
import { HEAD_FORBIDDEN, TAIL_FORBIDDEN } from '../lib/text'

const headChars = [...HEAD_FORBIDDEN]
const tailChars = [...TAIL_FORBIDDEN]

function clampInt(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo
  return Math.min(hi, Math.max(lo, Math.round(v)))
}

function step(key: 'rowsPerCol' | 'colsPerSheet' | 'gapCells', delta: number, lo: number, hi: number) {
  state.settings[key] = clampInt(state.settings[key] + delta, lo, hi)
}

function onNumber(key: 'rowsPerCol' | 'colsPerSheet' | 'gapCells', e: Event, lo: number, hi: number) {
  const v = Number((e.target as HTMLInputElement).value)
  state.settings[key] = clampInt(v, lo, hi)
}

function locateViolation(key: string) {
  openViolation(key)
}

function resetAll() {
  resetSettings()
  state.autoFix = false
}
</script>

<template>
  <aside class="panel-left">
    <!-- 原稿 -->
    <section class="card">
      <h2 class="card__title">
        原稿
        <span class="card__title-extra">横着输入</span>
      </h2>
      <SourceEditor />
      <TraceReadout />
    </section>

    <!-- 帖式 -->
    <section class="card">
      <h2 class="card__title">
        帖式
        <span class="card__title-extra">右起竖列</span>
      </h2>

      <div class="field">
        <label class="field__label" for="rows-input">
          每列格数（一列多少格）
          <span class="field__value">{{ state.settings.rowsPerCol }} 格/列</span>
        </label>
        <div class="stepper-row">
          <button type="button" class="step-btn" aria-label="减少每列格数"
            @click="step('rowsPerCol', -1, 4, 20)">−</button>
          <input
            id="rows-input"
            class="step-input"
            type="number"
            min="4"
            max="20"
            :value="state.settings.rowsPerCol"
            @change="onNumber('rowsPerCol', $event, 4, 20)"
          />
          <button type="button" class="step-btn" aria-label="增加每列格数"
            @click="step('rowsPerCol', 1, 4, 20)">＋</button>
          <input
            type="range"
            min="4"
            max="20"
            :value="state.settings.rowsPerCol"
            @input="state.settings.rowsPerCol = clampInt(Number(($event.target as HTMLInputElement).value), 4, 20)"
          />
        </div>
      </div>

      <div class="field">
        <label class="field__label" for="cols-input">
          每张帖的列数
          <span class="field__value">{{ state.settings.colsPerSheet }} 列/帖</span>
        </label>
        <div class="stepper-row">
          <button type="button" class="step-btn" aria-label="减少每帖列数"
            @click="step('colsPerSheet', -1, 1, 12)">−</button>
          <input
            id="cols-input"
            class="step-input"
            type="number"
            min="1"
            max="12"
            :value="state.settings.colsPerSheet"
            @change="onNumber('colsPerSheet', $event, 1, 12)"
          />
          <button type="button" class="step-btn" aria-label="增加每帖列数"
            @click="step('colsPerSheet', 1, 1, 12)">＋</button>
          <input
            type="range"
            min="1"
            max="12"
            :value="state.settings.colsPerSheet"
            @input="state.settings.colsPerSheet = clampInt(Number(($event.target as HTMLInputElement).value), 1, 12)"
          />
        </div>
      </div>

      <div class="field">
        <div class="field__label">分段留白</div>
        <div class="radio-cards">
          <label
            class="radio-card"
            :class="{ 'is-active': state.settings.paragraphMode === 'new-column' }"
          >
            <input
              type="radio"
              name="paragraph-mode"
              style="position: absolute; opacity: 0; pointer-events: none"
              :checked="state.settings.paragraphMode === 'new-column'"
              @change="state.settings.paragraphMode = 'new-column'"
            />
            新段另起一列
            <small>段尾剩余格作留白，下一段从右邻新列开始</small>
          </label>
          <label
            class="radio-card"
            :class="{ 'is-active': state.settings.paragraphMode === 'continue' }"
          >
            <input
              type="radio"
              name="paragraph-mode"
              style="position: absolute; opacity: 0; pointer-events: none"
              :checked="state.settings.paragraphMode === 'continue'"
              @change="state.settings.paragraphMode = 'continue'"
            />
            接在后面
            <small>段间留空格，下一段紧接同列往下排</small>
          </label>
        </div>
        <div v-if="state.settings.paragraphMode === 'continue'" class="gap-row">
          段间留白
          <button type="button" class="step-btn" style="width:26px;height:26px"
            @click="step('gapCells', -1, 0, 4)">−</button>
          <b style="min-width: 34px; text-align: center">{{ state.settings.gapCells }} 格</b>
          <button type="button" class="step-btn" style="width:26px;height:26px"
            @click="step('gapCells', 1, 0, 4)">＋</button>
        </div>
      </div>

      <div class="switch-row">
        <span>范字浅墨（描红用）</span>
        <button
          type="button"
          class="switch"
          :class="{ 'is-on': state.inkLight }"
          role="switch"
          :aria-checked="state.inkLight"
          @click="state.inkLight = !state.inkLight"
        ></button>
      </div>

      <div class="panel-footer-actions">
        <button type="button" class="btn btn--ghost btn--sm" @click="resetAll">恢复默认帖式</button>
      </div>
    </section>

    <!-- 合占一格 -->
    <section class="card">
      <h2 class="card__title">
        合占一格
        <span class="card__title-extra">老师勾选可用类别</span>
      </h2>

      <label class="check-row">
        <input
          type="checkbox"
          :checked="state.settings.merges.digitPair"
          @change="setMerge('digitPair', ($event.target as HTMLInputElement).checked)"
        />
        <span>
          <b>连续数字两两合占</b>
          <p>如「12」挤进同一格，格内左右两个小字，各自保留原稿位置</p>
        </span>
      </label>

      <label class="check-row">
        <input
          type="checkbox"
          :checked="state.settings.merges.punctAttach"
          @change="setMerge('punctAttach', ($event.target as HTMLInputElement).checked)"
        />
        <span>
          <b>句读标点附前字</b>
          <p>句号、逗号、顿号、问号、叹号等挤进前一个字的格子，可化解「标点开新列」</p>
        </span>
      </label>

      <label class="check-row">
        <input
          type="checkbox"
          :checked="state.settings.merges.quoteAttach"
          @change="setMerge('quoteAttach', ($event.target as HTMLInputElement).checked)"
        />
        <span>
          <b>引号括号随字</b>
          <p>左引号/左括号跟后面的字同格，右引号/右括号附前字同格，落实「左引号留给后面的字」</p>
        </span>
      </label>
    </section>

    <!-- 避头尾 -->
    <section class="card">
      <h2 class="card__title">
        列首列尾限制
        <span class="card__title-extra">简化避头尾</span>
      </h2>

      <div class="rule-block">
        <div class="rule-block__label">列首不可放（句号 / 右引号类）</div>
        <div class="rule-chips">
          <span v-for="ch in headChars" :key="'h' + ch" class="chip chip--ban">{{ ch }}</span>
        </div>
      </div>
      <div class="rule-block">
        <div class="rule-block__label">列尾不可放（左引号 / 左括号类）</div>
        <div class="rule-chips">
          <span v-for="ch in tailChars" :key="'t' + ch" class="chip chip--ban">{{ ch }}</span>
        </div>
      </div>

      <div v-if="layout.violations.length > 0" class="violation-list">
        <button
          v-for="v in layout.violations"
          :key="v.key"
          type="button"
          class="violation-item"
          @click="locateViolation(v.key)"
        >
          <span class="violation-item__char">{{ v.char.ch }}</span>
          <span class="violation-item__body">
            <span class="violation-item__title">
              {{ v.kind === 'head' ? '列首禁则' : '列尾禁则' }}
              <span v-if="v.acrossPage" style="color: var(--vermilion)">· 换页处</span>
            </span>
            <span class="violation-item__meta">
              第{{ v.pageIndex + 1 }}帖 · 右起第{{ v.colInPage + 1 }}列 · 第{{ v.row + 1 }}格
              <template v-if="v.neighborColIndex !== null">
                ｜相邻第{{ v.neighborColIndex + 1 }}列
              </template>
            </span>
          </span>
          <span class="violation-item__go">查看 ›</span>
        </button>
      </div>
      <div v-else class="empty-ok">
        当前排法没有触发列首 / 列尾限制，所有字都能照规则塞进格子。
      </div>

      <div class="panel-footer-actions">
        <button
          type="button"
          class="btn"
          :class="state.autoFix ? 'btn--primary' : 'btn--print'"
          @click="toggleAutoFix()"
        >
          {{ state.autoFix ? '✓ 已自动挪格避让（点击恢复原始排法）' : '按规则自动挪格' }}
        </button>
      </div>

      <ul v-if="state.autoFix && layout.repairNotes.length" class="repair-notes" style="margin-top:10px">
        <li v-for="(n, i) in layout.repairNotes" :key="i">{{ n }}</li>
      </ul>
    </section>
  </aside>
</template>
