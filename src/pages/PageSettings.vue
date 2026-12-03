<script setup lang="ts">
import { ref } from 'vue'
import { toastStore } from '../notify/store'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const checkUpdate = () => {
  toastStore.notify({ kind: 'info', title: '已是最新版本', dedupeKey: 'check-update' })
}

const clearCache = () => {
  const h = toastStore.notify({ kind: 'pending', title: '正在清理缓存…' })
  setTimeout(() => h.update({ kind: 'success', title: '缓存已清理' }), 1200)
}

const resetSettings = () => {
  toastStore.notify({
    kind: 'error',
    title: '恢复默认设置需要确认',
    body: '当前自定义配置将被覆盖',
    actions: [
      {
        label: '确认恢复',
        role: 'confirm',
        run: async () => {
          await sleep(600)
          toastStore.notify({ kind: 'success', title: '已恢复默认设置' })
        },
      },
    ],
  })
}

// ---------- 可重放的完整演示 ----------
const playing = ref(false)

const playDemo = async () => {
  if (playing.value) return
  playing.value = true
  try {
    // ① 同类普通提醒连发 -> 合并成一条 ×3
    toastStore.notify({ kind: 'info', title: '草稿已自动保存', dedupeKey: 'demo-draft', duration: 5000 })
    await sleep(300)
    toastStore.notify({ kind: 'info', title: '草稿已自动保存', dedupeKey: 'demo-draft', duration: 5000 })
    await sleep(300)
    toastStore.notify({ kind: 'info', title: '草稿已自动保存', dedupeKey: 'demo-draft', duration: 5000 })
    await sleep(400)

    // ② 两条不同的普通提示,各占一条,不会被合并
    toastStore.notify({ kind: 'info', title: '主题已切换为深色', duration: 5000 })
    await sleep(300)
    toastStore.notify({ kind: 'info', title: '快捷键方案已启用', duration: 5000 })
    await sleep(300)

    // ③ 一个等待中的操作,占住第三个可见位
    const upload = toastStore.notify({ kind: 'pending', title: '正在上传使用日志…' })
    await sleep(300)

    // ④ 可见位已满,这条进入排队
    toastStore.notify({ kind: 'info', title: '有 3 位协作者在线', duration: 5000 })
    await sleep(1500)

    // ⑤ 等待中的操作失败:原地变成常驻错误,带重试
    upload.update({
      kind: 'error',
      title: '使用日志上传失败',
      body: '网络连接中断,请检查网络后重试',
      actions: [
        {
          label: '重试',
          role: 'retry',
          run: async (ctx) => {
            await sleep(1500)
            if (!toastStore.isCurrent(upload.id, ctx.attempt)) return
            upload.update({ kind: 'success', title: '使用日志上传成功' })
          },
        },
      ],
    })
  } finally {
    playing.value = false
  }
}
</script>

<template>
  <section>
    <h2>设置页</h2>
    <p class="hint">
      「回放完整演示」会一口气触发 7 条提示再让上传失败,依次能看到:合并(×3)、排队(上限 3
      条)、等待中原地变错误、错误常驻可重试。
    </p>
    <div class="btn-row">
      <button @click="checkUpdate">检查更新(可连点合并)</button>
      <button @click="clearCache">清理缓存(等待→成功)</button>
      <button @click="resetSettings">恢复默认设置(需确认)</button>
      <button class="primary" :disabled="playing" @click="playDemo">
        {{ playing ? '演示播放中…' : '▶ 回放完整演示' }}
      </button>
    </div>
  </section>
</template>
