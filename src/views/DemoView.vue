<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ASSET_REGISTRY, THEMES } from '../data'
import {
  abortAll,
  armOneShotInterrupt,
  clearInterruptRule,
  inflightCount,
  netState,
  setBrokenAssets,
  setOffline,
} from '../mock/network'
import { allSaved, getSaved, syncProgress } from '../offline/store'
import { publishedVersionOf, publishVersion } from '../offline/publish'

const p = syncProgress()
const busy = computed(() => p.running)
const inflight = ref(0)
setInterval(() => (inflight.value = inflightCount()), 300)

const allAssetIds = Object.keys(ASSET_REGISTRY)
const brokenSet = ref(new Set(netState.brokenAssets))

function toggleBroken(id: string) {
  if (brokenSet.value.has(id)) brokenSet.value.delete(id)
  else brokenSet.value.add(id)
  brokenSet.value = new Set(brokenSet.value)
  setBrokenAssets([...brokenSet.value])
}

function repairAll() {
  brokenSet.value = new Set()
  setBrokenAssets([])
}

const scenarios = [
  {
    key: 'interrupt',
    title: '场景 1：下载中断 → 断点续存',
    setup: () => {
      setOffline(false)
      clearInterruptRule()
      armOneShotInterrupt(2)
    },
    setupLabel: '恢复在线，并设定：第 2 个开始下载的配图自动掐断一次',
    steps: [
      '点「应用场景」后，到资料列表对 TurboDry T3 v1 点「保存到本机」',
      '第 2 张图下载时任务中断，列表中该版本标记为「不完整」，已收到的第 1 张图已落盘',
      '再次点「补齐重试」：进度面板显示本地命中，已收到的图不会重新下载，只补剩余文件',
    ],
  },
  {
    key: 'missing',
    title: '场景 2：新版缺一个依赖 → 旧版保留 → 修复后补齐',
    setup: () => {
      setOffline(false)
      brokenSet.value = new Set(['turbo-pump'])
      setBrokenAssets(['turbo-pump'])
    },
    setupLabel: '恢复在线，让 turbo-pump.svg 在服务器上缺失（返回 500）',
    steps: [
      '先在资料列表完整保存 TurboDry T3 v1（旧版四图齐全）',
      '对 v2 点保存：三张图成功，turbo-pump 失败，v2 标记为不完整并列出失败文件；v1 的「离线就绪」状态不变',
      '在本页下方「服务器文件状态」勾选恢复 turbo-pump，回到 v2 点「补齐重试」，已有三图全部本地命中，只下载缺失的一张',
    ],
  },
  {
    key: 'split',
    title: '场景 3：一张卡拆成两张，读一半不被换版',
    setup: () => {
      setOffline(false)
      repairAll()
    },
    setupLabel: '恢复在线并修复全部文件，保证两版都能完整保存',
    steps: [
      '把 AquaPro X1 的 v1、v2 都保存到本机，并在资料列表点「发布 v1」',
      '打开 AquaPro 阅读页，滚动到「投放洗涤剂与柔顺剂」卡片中部（位置会自动记录）',
      '回到资料列表点「发布 v2」，再回到阅读页：出现更新横幅，但页面仍是 v1，配图与正文没有被换掉',
      '点「同意切换到 v2」：旧卡已拆成「投放洗衣粉」「投放洗衣液与柔顺剂」两张，阅读位置落到拆分后的第一张，顶部出现位置恢复提示',
    ],
  },
  {
    key: 'offline',
    title: '场景 4：在线保存 → 关网重开',
    setup: () => {
      repairAll()
    },
    setupLabel: '修复全部文件（网络开关在下一步手动操作）',
    steps: [
      '在线时完整保存 AquaPro X1 v1，不要保存 TurboDry T3',
      '点页面右上角「关掉网络」，然后直接刷新浏览器（Cmd+R）重开小站',
      '打开 AquaPro：正文与配图全部来自本机，顶部显示「本机离线资料」',
      '打开 TurboDry：明确提示该版本从未保存、缺正文清单与配图，而不是白屏或无限加载',
      '进入「本地存储」页，断网状态下清理预览与共用图保留逻辑仍可查看',
    ],
  },
  {
    key: 'cleanup',
    title: '场景 5：共用配图引用计数与阅读保护',
    setup: () => {
      setOffline(false)
      repairAll()
    },
    setupLabel: '恢复在线并修复全部文件',
    steps: [
      '完整保存 AquaPro v1 与 TurboDry v1（两者共用 shared-safety，TurboDry 还持有 shared-filter）',
      '在「本地存储」打开 AquaPro v1 的清理预览：shared-safety 出现在「会保留」一栏并注明引用方',
      '清理 AquaPro v1 后，TurboDry 的两张共用图仍可正常打开',
      '打开任一阅读页后回到本存储页，对应分组出现「正在阅读」红点，清理弹窗要求勾选强制确认，避免误删正文',
    ],
  },
]

const runLog = ref<string[]>([])
function applyScenario(key: string) {
  const s = scenarios.find((x) => x.key === key)!
  s.setup()
  runLog.value.unshift(`[${new Date().toLocaleTimeString()}] 已应用：${s.title}`)
}

function resetDemo() {
  setOffline(false)
  repairAll()
  clearInterruptRule()
  runLog.value.unshift(`[${new Date().toLocaleTimeString()}] 演示环境已重置（本地已保存资料不受影响）`)
}

const serverContent = computed(() =>
  THEMES.flatMap((t) =>
    t.versions.map((v) => {
      const saved = getSaved(t.id, v.version)
      return {
        themeId: t.id,
        version: v.version,
        label: `${t.machine} v${v.version}`,
        saved: !!saved,
        complete: saved?.complete ?? false,
        published: publishedVersionOf(t.id) === v.version,
      }
    }),
  ),
)

function republish(themeId: string, v: number) {
  void publishVersion(themeId, v)
}
</script>

<template>
  <section class="stack">
    <div class="card">
      <h2>演示台</h2>
      <p class="muted" style="margin-top: 0">
        全部网络状况都是页面内模拟（不碰系统网络），刷新后状态保留，方便按下面的步骤验证。真实设备上也可以直接用浏览器 DevTools 的
        Network → Offline 再验证一遍，效果相同。
      </p>
      <div class="row">
        <button class="primary" @click="setOffline(!netState.offline)">
          {{ netState.offline ? '恢复网络（模拟）' : '关掉网络（模拟）' }}
        </button>
        <button :disabled="!busy && inflight === 0" @click="abortAll()">立即中断所有进行中的下载</button>
        <button @click="resetDemo">重置演示环境</button>
        <span class="badge" :class="netState.offline ? 'bad' : 'ok'">
          {{ netState.offline ? '当前离线' : `当前在线 · 在途请求 ${inflight}` }}
        </span>
      </div>
      <p v-if="netState.interruptNextAt !== null" class="muted small" style="margin-bottom: 0">
        一次性中断已布防：第 {{ netState.interruptNextAt }} 个开始下载的配图会被掐断（触发后自动解除）。
      </p>
    </div>

    <div v-for="s in scenarios" :key="s.key" class="card scenario">
      <header class="row between">
        <h3 style="margin: 0">{{ s.title }}</h3>
        <button class="primary" @click="applyScenario(s.key)">应用场景</button>
      </header>
      <p class="muted setup">{{ s.setupLabel }}</p>
      <ol class="steps">
        <li v-for="(step, i) in s.steps" :key="i">{{ step }}</li>
      </ol>
    </div>

    <div class="card">
      <h3>服务器文件状态（勾选 = 缺失，请求返回 500）</h3>
      <div class="asset-grid">
        <label v-for="id in allAssetIds" :key="id" class="asset-check" :class="{ broken: brokenSet.has(id) }">
          <input type="checkbox" :checked="brokenSet.has(id)" @change="toggleBroken(id)" />
          <span>
            <strong>{{ ASSET_REGISTRY[id].label }}</strong>
            <span class="mono">{{ id }}</span>
          </span>
        </label>
      </div>
      <div class="row" style="margin-top: 10px">
        <button @click="repairAll">全部恢复</button>
        <span class="muted small">缺失清单当前：{{ [...brokenSet].join(', ') || '无' }}</span>
      </div>
    </div>

    <div class="card">
      <h3>资料总览</h3>
      <table class="overview">
        <thead>
          <tr>
            <th>资料</th>
            <th>发布状态</th>
            <th>本机保存情况</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in serverContent" :key="row.themeId + row.version">
            <td>{{ row.label }}</td>
            <td><span class="badge" :class="row.published ? 'info' : 'gray'">{{ row.published ? '已发布' : '旧版' }}</span></td>
            <td>
              <span v-if="!row.saved" class="badge gray">未保存</span>
              <span v-else-if="row.complete" class="badge ok">离线就绪</span>
              <span v-else class="badge warn">不完整</span>
            </td>
            <td>
              <button :disabled="row.published" @click="republish(row.themeId, row.version)">发布此版</button>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="muted small">本机当前共保存 {{ allSaved().length }} 组。详细清理见 <RouterLink to="/storage">本地存储</RouterLink>。</p>
    </div>

    <div v-if="runLog.length" class="card">
      <h3>操作记录</h3>
      <ul class="log">
        <li v-for="(line, i) in runLog" :key="i" class="mono">{{ line }}</li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.row.between {
  justify-content: space-between;
}

.small {
  font-size: 12.5px;
}

.setup {
  font-size: 13px;
  margin: 8px 0;
}

.steps {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.asset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 8px;
}

.asset-check {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 8px 10px;
  font-size: 13px;
}

.asset-check.broken {
  border-color: var(--red);
  background: var(--red-soft);
}

.asset-check span {
  display: flex;
  flex-direction: column;
}

.overview {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}

.overview th,
.overview td {
  text-align: left;
  border-bottom: 1px solid var(--line);
  padding: 8px 6px;
}

.log {
  margin: 0;
  padding-left: 18px;
  font-size: 12.5px;
}
</style>
