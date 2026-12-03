<script setup lang="ts">
import { toastStore } from '../notify/store'
import type { ToastHandle } from '../notify/types'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 模拟一个接口请求 */
function fakeRequest(ms: number, shouldFail = false, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => (shouldFail ? reject(new Error('请求失败')) : resolve()), ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(new Error('已取消'))
    })
  })
}

// 1. 普通提示:快速连点会合并成一条并显示次数
const saveDraft = () => {
  toastStore.notify({
    kind: 'info',
    title: '草稿已自动保存',
    dedupeKey: 'draft-save',
    duration: 3000,
  })
}

// 2. 等待中的操作 -> 完成:在同一条提示上原地变化
const submitOrder = () => {
  const h = toastStore.notify({ kind: 'pending', title: '正在提交订单…' })
  fakeRequest(1500, false, getSignal(h))
    .then(() => h.update({ kind: 'success', title: '订单提交成功' }))
    .catch(() => {}) // 被取消(提示已关)时静默
}

// 3. 带撤销的提示
const deleteOrder = () => {
  const h = toastStore.notify({
    kind: 'info',
    title: '订单 #1024 已删除',
    duration: 6000,
    actions: [
      {
        label: '撤销',
        role: 'undo',
        run: async () => {
          await sleep(400)
          h.update({ kind: 'success', title: '已撤销删除', body: '订单 #1024 已恢复' })
        },
      },
    ],
  })
}

// 4. 等待中 -> 失败:原地变成需要确认的错误,带重试;重试防重复触发
const syncStock = () => {
  const h = toastStore.notify({ kind: 'pending', title: '正在同步库存…' })
  fakeRequest(1800, true, getSignal(h))
    .then(() => {})
    .catch((e: Error) => {
      if (e.message === '已取消') return
      h.update({
        kind: 'error',
        title: '库存同步失败',
        body: '服务器返回 500,请重试',
        actions: [
          {
            label: '重试',
            role: 'retry',
            run: async (ctx) => {
              await fakeRequest(1200, false, ctx.signal)
              if (!toastStore.isCurrent(h.id, ctx.attempt)) return // 晚回的旧响应不顶新结果
              h.update({ kind: 'success', title: '库存同步成功' })
            },
          },
        ],
      })
    })
}

// 5. 晚回场景:重试很慢,期间关掉再重新导出,旧的晚回响应不会顶掉新提示
const exportReport = () => {
  const h = toastStore.notify({ kind: 'pending', title: '正在导出报表…' })
  fakeRequest(1000, true, getSignal(h))
    .then(() => {})
    .catch((e: Error) => {
      if (e.message === '已取消') return
      h.update({
        kind: 'error',
        title: '报表导出失败',
        body: '重试响应很慢(4 秒),可趁机关掉再重新导出对比',
        actions: [
          {
            label: '重试',
            role: 'retry',
            run: async (ctx) => {
              await fakeRequest(4000, false, ctx.signal)
              if (!toastStore.isCurrent(h.id, ctx.attempt)) return
              h.update({ kind: 'success', title: '报表导出成功' })
            },
          },
        ],
      })
    })
}

// 每条提示的取消信号只控制它自己的请求,关掉一条不会误取消同组其他操作
function getSignal(h: ToastHandle) {
  const t = toastStore.visible.find((x) => x.id === h.id) ?? toastStore.queue.find((x) => x.id === h.id)
  return t?.abort.signal
}
</script>

<template>
  <section>
    <h2>订单页</h2>
    <p class="hint">试试:快速连点「保存草稿」;导出报表失败后点重试,趁 4 秒内关掉再重新导出。</p>
    <div class="btn-row">
      <button @click="saveDraft">保存草稿(可连点合并)</button>
      <button @click="submitOrder">提交订单(等待→成功)</button>
      <button @click="deleteOrder">删除订单(带撤销)</button>
      <button @click="syncStock">同步库存(等待→失败→重试)</button>
      <button @click="exportReport">导出报表(慢重试)</button>
    </div>
  </section>
</template>
