<script setup lang="ts">
import { RouterLink } from 'vue-router'
import KeyboardHints from '../components/KeyboardHints.vue'
import { audition } from '../audio/manager'

const scenarios = [
  {
    icon: '📚',
    title: '词语课',
    to: '/words',
    desc: '7 条词语读音同屏可见，含两条慢准备样音和一条损坏样音。展开任意词语可看到第二个试听控制、单字标亮与进度拖动。',
    tags: ['多条同屏 · 只响一条', '慢加载竞态', '失败可重试']
  },
  {
    icon: '💬',
    title: '例句课',
    to: '/sentences',
    desc: '两个例句组共 5 个段落：每段可单独试听，也可「从头依次放」。暂停、拖到边界、跳到另一段时，逐词标亮始终与播放位置一致。',
    tags: ['分段试听', '顺序连读', '拖尾 / 跳转对齐']
  },
  {
    icon: '🎧',
    title: '本地演练',
    to: '/drill',
    desc: '固定三段听力演练：按顺序听三段；第二段在假时间表中第一次读取失败，队列会自动跳过并继续第三段，之后可单独重试第二段。',
    tags: ['三段顺序', '中段失败续听', '零外部音频']
  }
]

const guarantees = [
  ['唯一发声', '全局管理器保证同一时刻只有当前选中的一条在响；切换时旧声音立即止住，按钮图标、进度与暂停状态逐条对应。'],
  ['晚到不响', '每次播放有会话世代号；连点三条后，最晚准备好的旧条目只会变成「已就绪」，绝不会突然开播。'],
  ['双控制同步', '列表行按钮、展开说明播放器、底部播放条绑定同一份响应式状态，任一边操作其余立即跟上。'],
  ['离开即净', '翻页时播放状态跨页保留、回来不重复播放；点「退出课程」后定时器与晚到加载全部失效。']
]
</script>

<template>
  <div class="page home-page">
    <section class="hero card">
      <p class="eyebrow">Vue 3 · TypeScript · Vite · Web Audio</p>
      <h1 class="hero__title">课程短语音试听控件<br /><span>可复用、状态可核对的本地示例</span></h1>
      <p class="hero__desc">
        页面上同时摆着多条词语和例句，你操作哪条，就只有哪条出声。
        所有「声音」都是浏览器用振荡器实时合成的小样音，并用一张假时间表模拟
        慢准备与读不出的样音——不需要麦克风，也不需要任何音频文件。
      </p>
      <div class="hero__actions">
        <RouterLink to="/words" class="btn btn--primary btn--lg">进入词语课</RouterLink>
        <RouterLink to="/sentences" class="btn btn--soft btn--lg">进入例句课</RouterLink>
        <RouterLink to="/drill" class="btn btn--ghost btn--lg">直接开始本地演练</RouterLink>
      </div>
      <KeyboardHints />
    </section>

    <section class="route-grid" aria-label="课程页面">
      <RouterLink
        v-for="s in scenarios"
        :key="s.to"
        :to="s.to"
        class="route-card card"
      >
        <span class="route-card__icon" aria-hidden="true">{{ s.icon }}</span>
        <h2>{{ s.title }}</h2>
        <p>{{ s.desc }}</p>
        <ul class="tag-row">
          <li v-for="t in s.tags" :key="t" class="tag">{{ t }}</li>
        </ul>
        <span class="route-card__go">打开页面 →</span>
      </RouterLink>
    </section>

    <section class="card guarantee">
      <h2>行为保证（对应需求逐条可验）</h2>
      <div class="guarantee__grid">
        <article v-for="[title, body] in guarantees" :key="title" class="guarantee__item">
          <h3>{{ title }}</h3>
          <p>{{ body }}</p>
        </article>
      </div>
      <div class="guarantee__demo">
        <p>想立刻验证「连点三条、晚到不响」？</p>
        <button type="button" class="btn btn--primary" @click="audition.runRaceDemo()">
          跑一遍竞态演示（自动连点三条）
        </button>
        <RouterLink to="/words" class="btn btn--ghost">或到词语课手动点击</RouterLink>
      </div>
    </section>
  </div>
</template>
