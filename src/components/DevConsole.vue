<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { catalogStore } from '../stores/catalog'
import { networkConfig } from '../data/mockApi'

const store = catalogStore
const state = store.state
const route = useRoute()

const delayPageInput = ref<number>(3)
const delayMsInput = ref<number>(1600)
const failPageInput = ref<number>(2)

function applyDelayRule(): void {
  const page = Number(delayPageInput.value)
  const ms = Number(delayMsInput.value)
  if (!Number.isInteger(page) || page < 1 || !Number.isFinite(ms) || ms < 0) return
  networkConfig.delayPage = page
  networkConfig.delayMs = ms
  store.note(`已设置延迟规则：第 ${page} 页每次请求额外延迟 ${ms}ms`)
}

function clearDelayRule(): void {
  networkConfig.delayPage = null
  store.note('已清除指定页延迟规则')
}

function armFailure(): void {
  const page = Number(failPageInput.value)
  if (!Number.isInteger(page) || page < 1) return
  networkConfig.failOncePage = page
  store.note(`已武装首次失败：第 ${page} 页的下一次请求将失败一次，之后重试可成功`)
}

function onOutOfOrderChange(event: Event): void {
  networkConfig.outOfOrder = (event.target as HTMLInputElement).checked
  store.note(networkConfig.outOfOrder ? '已开启乱序到达：并发请求中后页先返回，按页号归位' : '已关闭乱序到达')
}

function deleteCurrentDetail(): void {
  if (route.name !== 'detail') return
  store.deleteSpecimen(String(route.params.id), { setAnchor: true })
}

function deleteAnchor(): void {
  if (state.anchor) store.deleteSpecimen(state.anchor.id, { setAnchor: true })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && state.consoleOpen) store.toggleConsole(false)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <template v-if="state.consoleOpen">
      <div class="console-backdrop" data-testid="console-backdrop" @click="store.toggleConsole(false)"></div>
      <aside class="console-drawer" data-testid="dev-console" role="dialog" aria-label="演练控制台">
        <header class="console-head">
          <div>
            <h2>演练控制台</h2>
            <span class="sub">故障注入 · 数据变更 · 请求追踪（仅影响本地 Mock）</span>
          </div>
          <button type="button" class="console-close" data-testid="console-close" aria-label="关闭演练台" @click="store.toggleConsole(false)">
            ✕
          </button>
        </header>

        <div class="console-body">
          <!-- 故障注入 -->
          <section class="console-section">
            <h3>分页网络故障</h3>

            <div class="field-row">
              <label for="delay-page">延迟第</label>
              <input id="delay-page" v-model.number="delayPageInput" type="number" min="1" max="30" data-testid="delay-page-input" />
              <label for="delay-ms">页，额外</label>
              <input id="delay-ms" v-model.number="delayMsInput" type="number" min="0" step="100" style="width: 92px" data-testid="delay-ms-input" />
              <label for="delay-ms">ms</label>
              <button type="button" class="btn btn-small btn-primary" data-testid="apply-delay" @click="applyDelayRule">应用</button>
            </div>
            <div>
              <span v-if="networkConfig.delayPage !== null" class="rule-chip" data-testid="delay-rule-chip">
                第 {{ networkConfig.delayPage }} 页 +{{ networkConfig.delayMs }}ms
                <button type="button" aria-label="清除延迟规则" @click="clearDelayRule">×</button>
              </span>
              <span v-else class="field-hint">未设置指定页延迟；基础延迟 {{ networkConfig.baseLatency }}ms ± {{ networkConfig.jitter }}ms</span>
            </div>

            <div class="field-row" style="margin-top: 12px">
              <label for="fail-page">让第</label>
              <input id="fail-page" v-model.number="failPageInput" type="number" min="1" max="30" data-testid="fail-page-input" />
              <label for="fail-page">页首次加载失败</label>
              <button type="button" class="btn btn-small btn-danger" data-testid="arm-fail" @click="armFailure">武装</button>
            </div>
            <div>
              <span v-if="networkConfig.failOncePage !== null" class="rule-chip" data-testid="fail-armed-chip" style="background: var(--red-soft); color: var(--red)">
                已武装：第 {{ networkConfig.failOncePage }} 页下一次请求失败
              </span>
              <span v-else class="field-hint">武装后该页第一次请求报错，页槽内出现「重试本页」，重试即成功</span>
            </div>

            <div class="field-row" style="margin-top: 12px">
              <label class="switch-label">
                <span class="switch">
                  <input type="checkbox" data-testid="out-of-order-toggle" :checked="networkConfig.outOfOrder" @change="onOutOfOrderChange" />
                  <span class="switch-track"></span>
                </span>
                乱序到达（后页先回）
              </label>
            </div>
            <div class="field-row">
              <label for="base-latency" style="min-width: 64px">基础延迟</label>
              <input id="base-latency" v-model.number="networkConfig.baseLatency" type="range" min="0" max="700" step="20" data-testid="base-latency" />
              <span style="width: 52px; text-align: right; font-size: 12px" data-testid="base-latency-value">{{ networkConfig.baseLatency }}ms</span>
            </div>
          </section>

          <!-- 排序（详情页停留时也能切换） -->
          <section class="console-section">
            <h3>排序方式</h3>
            <div class="sort-mini">
              <button
                type="button"
                class="btn btn-small"
                data-testid="console-sort-code"
                :class="{ 'btn-primary': state.sort === 'code' }"
                @click="store.setSort('code')"
              >
                按编号
              </button>
              <button
                type="button"
                class="btn btn-small"
                data-testid="console-sort-name"
                :class="{ 'btn-primary': state.sort === 'name' }"
                @click="store.setSort('name')"
              >
                按名称
              </button>
            </div>
          </section>

          <!-- 数据变更 -->
          <section class="console-section">
            <h3>样例数据演练（revision {{ state.dataVersion }}）</h3>
            <div class="console-actions">
              <button type="button" class="btn" data-testid="insert-specimen" @click="store.insertSpecimen()">
                ＋ 插入一条虚构标本
              </button>
              <button
                type="button"
                class="btn btn-danger"
                data-testid="delete-current-detail"
                :disabled="route.name !== 'detail'"
                @click="deleteCurrentDetail"
              >
                删除当前详情标本{{ route.name === 'detail' ? `（${route.params.id}）` : '（需先进入详情）' }}
              </button>
              <button
                type="button"
                class="btn btn-danger"
                data-testid="delete-anchor"
                :disabled="!state.anchor"
                @click="deleteAnchor"
              >
                删除返回锚点项{{ state.anchor ? `（${state.anchor.name}）` : '（先在列表点一张卡片）' }}
              </button>
              <button type="button" class="btn" data-testid="reset-data" @click="store.resetData()">
                ↺ 重置为 300 条种子数据
              </button>
            </div>
            <p class="field-hint" style="margin-top: 8px">
              在详情页打开本台做增删 / 换排序，再点页面返回或浏览器后退，列表会以记录 id 重新定位；记录被删时落到邻近条目。
            </p>
          </section>

          <!-- 请求日志 -->
          <section class="console-section">
            <h3>请求与归位日志（最近 40 条）</h3>
            <ul class="log-list" data-testid="request-log">
              <li v-if="state.logs.length === 0" class="log-entry">
                <span class="log-detail">尚无请求，滚动列表或点击「乱序并发」开始。</span>
              </li>
              <li v-for="log in state.logs" :key="log.id" class="log-entry" :class="log.outcome" :data-testid="`log-${log.id}`">
                <span class="log-time">{{ log.time }}</span>
                <span class="log-tag">
                  {{ log.outcome === 'ok' ? 'OK' : log.outcome === 'error' ? 'FAIL' : 'DROP' }}
                  {{ log.page > 0 ? `p${log.page}` : '' }}
                </span>
                <span class="log-detail">[{{ log.sort }}] {{ log.detail }}</span>
              </li>
            </ul>
          </section>

          <p class="console-foot">
            数据与故障配置只存在于当前页面内存；刷新页面即恢复初始状态。推荐配合浏览器 DevTools 切到 390px 窄屏观察长说明换行。
          </p>
        </div>
      </aside>
    </template>
  </Teleport>
</template>
