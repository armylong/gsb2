<script setup lang="ts">
import { ref } from 'vue'
import MathEditor from './components/MathEditor.vue'
import { fraction, power, row, text, paren } from './model/mathModel'

// 样例一初始：(x^2 + 1) / (a/b)  —— 三层：分数 > 乘方/分数 > 各自槽位
const sampleOne = row([
  fraction(
    row([power(row([text('x')]), row([text('2')])), text('+1')]),
    row([fraction(row([text('a')]), row([text('b')]))]),
  ),
])

// 样例二初始：半截式子 2*(a+?)，括号里留一个待填结构（乘方空指数），必须补全才能送出
const sampleTwo = row([
  text('2*'),
  paren(row([text('a+'), power(row([text('b')]), row())])),
])

const lastSubmit = ref<string | null>(null)
function onSubmit(text: string) {
  lastSubmit.value = text
}
</script>

<template>
  <div class="app-head">
    <h1>分数 / 乘方 数学式输入框 · 本地试填页</h1>
    <p>只用键盘也能把嵌套式子改明白：方向键进出分子、分母、指数，空槽有浅色占位。</p>
  </div>

  <div class="convention">
    <strong>纯文本约定</strong>
    <ul style="margin: 6px 0 0; padding-left: 20px">
      <li>数字、字母、<code>+</code> <code>-</code> <code>*</code>（界面显示 ×）<code>( )</code> 直接输入</li>
      <li>乘方 <code>a^b</code>（或按 <code>^</code>）、分数 <code>a/b</code>（或按 <code>/</code>），二者同级、左结合</li>
      <li>分数的分子/分母里出现加减等运算时自动加括号，如 <code>(a+b)/(c-d)</code>，与分数外运算分清</li>
      <li>粘贴缺一边或含非法字符时，提示出错位置，原式保留不动</li>
    </ul>
  </div>

  <div class="task-card">
    <strong>试填样例 ①（键盘在三层结构间来回改）</strong>
    <ol>
      <li>用 <span class="kbd">←</span><span class="kbd">→</span> 走进分母里的分数，再用 <span class="kbd">↑</span><span class="kbd">↓</span> 回到分子的乘方指数上。</li>
      <li>把指数 <code>2</code> 改成 <code>3</code>（退格后输入），再给分母分数的分子补一个 <code>+1</code>。</li>
      <li>点「导出纯文本」复制，再「粘贴文本…」贴回一个新编辑器，确认还是同一个式子（可故意删一半括号看报错位置）。</li>
      <li>全程用 <span class="kbd">⌘Z</span> / <span class="kbd">⌘⇧Z</span> 撤销恢复，光标会回到对应位置。</li>
    </ol>
  </div>
  <MathEditor title="样例① 三层嵌套" :initial="sampleOne" @submit="onSubmit" />

  <div class="task-card">
    <strong>试填样例 ②（半截式子，补全才能送出）</strong>
    <ol>
      <li>初始式子 <code>2*(a+b^?)</code> 的乘方指数是空槽，顶部状态显示「还有空槽没填」，确认送出按钮禁用。</li>
      <li>点进指数占位填 <code>2</code>，状态变绿后送出。</li>
      <li>试试选中括号里一段，用「选区包成分数 / 括号」，再用退格拆空结构，观察另一槽内容被留住。</li>
    </ol>
  </div>
  <MathEditor title="样例② 补全空槽" :initial="sampleTwo" @submit="onSubmit" />

  <div class="task-card">
    <strong>空白编辑器</strong>：从工具栏插分数/乘方，或直接敲 <code>/</code> <code>^</code>，粘贴解析失败在这里也能看到定位提示。
  </div>
  <MathEditor title="空白练手" @submit="onSubmit" />

  <div v-if="lastSubmit" class="task-card">
    最近一次送出：<code>{{ lastSubmit }}</code>
  </div>
</template>
