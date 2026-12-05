<script setup lang="ts">
import { reading } from '../store/console'

interface ShortcutRow {
  keys: string[]
  desc: string
}

const rows: ShortcutRow[] = [
  { keys: ['↑', '↓'], desc: '在当前（筛选后的）时间线中上下移动选中条目，自动最小幅度滚动' },
  { keys: ['J', 'K'], desc: '与 ↑ / ↓ 相同，适合打字姿势' },
  { keys: ['N'], desc: '依次跳到“走开期间”到达的下一条未读新事件（含补到条目）' },
  { keys: ['Shift', 'N'], desc: '跳到上一条未读新事件' },
  { keys: ['Enter'], desc: '展开 / 收起当前选中的条目（含事实、详情与更正留痕）' },
  { keys: ['F'], desc: '开启 / 关闭底部跟随新消息；切回跟随后已读标记按真实浏览更新' },
  { keys: ['Esc'], desc: '关闭弹窗；或在筛选状态下清除筛选并回到进入筛选前的阅读位置' },
  { keys: ['?'], desc: '打开 / 关闭本说明' },
]
</script>

<template>
  <teleport to="body">
    <transition name="overlay">
      <div v-if="reading.showHelp" class="modal-overlay" @click.self="reading.showHelp = false">
        <div class="modal" role="dialog" aria-modal="true" aria-label="键盘快捷键说明">
          <header class="modal-head">
            <div>
              <h2>键盘与交互说明</h2>
              <p>演示时建议：先让样例跑起来，向上翻旧段落观察锚定；再用 N 逐条找回补到的条目。</p>
            </div>
            <button class="modal-close" aria-label="关闭" @click="reading.showHelp = false">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </header>

          <ul class="shortcut-list">
            <li v-for="row in rows" :key="row.desc" class="shortcut-row">
              <span class="keys">
                <kbd v-for="k in row.keys" :key="k">{{ k }}</kbd>
              </span>
              <span class="desc">{{ row.desc }}</span>
            </li>
          </ul>

          <div class="modal-tips">
            <p><b>滚动锚定：</b>上方插入补旧条目、或任何卡片展开变高时，视口内文字保持原位，不会被拉回底部。</p>
            <p><b>阅读标记：</b>卡片在屏幕上停留约 0.35 秒、被键盘选中或主动跳转，才记为已浏览；切回跟随不会清空未读标记。</p>
            <p><b>样例二：</b>播放到中段闸门后，翻到列表中间（或点右侧「模拟翻到中段」）即触发连续补旧与更正。</p>
          </div>

          <footer class="modal-foot">
            <button class="btn btn-ink" @click="reading.showHelp = false">知道了</button>
          </footer>
        </div>
      </div>
    </transition>
  </teleport>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(38, 32, 22, 0.5);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  animation: overlay-in 0.18s ease both;
}
.modal {
  width: min(640px, 100%);
  max-height: min(86vh, 760px);
  overflow-y: auto;
  background: var(--paper-card);
  border: 1px solid var(--line-strong);
  border-radius: 16px;
  box-shadow: 0 30px 80px -20px rgba(20, 15, 5, 0.6);
  padding: 22px 24px 18px;
  animation: modal-in 0.22s ease both;
}
.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.modal-head h2 {
  margin: 0 0 6px;
  font-family: var(--font-serif);
  font-size: 20px;
  letter-spacing: 0.06em;
}
.modal-head p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ink-soft);
}
.modal-close {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-soft);
}
.modal-close:hover {
  background: rgba(42, 37, 28, 0.08);
  color: var(--ink);
}
.shortcut-list {
  list-style: none;
  margin: 0 0 14px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.shortcut-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 9px 12px;
  background: rgba(255, 255, 255, 0.6);
  border: 1px solid var(--line);
  border-radius: 10px;
}
.keys {
  flex: none;
  display: inline-flex;
  gap: 4px;
  min-width: 96px;
  justify-content: flex-start;
}
kbd {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 700;
  background: #fff;
  border: 1px solid var(--line-strong);
  border-bottom-width: 2.5px;
  border-radius: 6px;
  padding: 3px 8px;
  color: var(--ink);
}
.desc {
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ink-soft);
}
.modal-tips {
  border-left: 3px solid var(--vermilion);
  background: var(--vermilion-soft);
  border-radius: 0 10px 10px 0;
  padding: 10px 14px;
  margin-bottom: 16px;
}
.modal-tips p {
  margin: 4px 0;
  font-size: 12px;
  line-height: 1.75;
  color: #6e3325;
}
.modal-foot {
  display: flex;
  justify-content: flex-end;
}
.overlay-enter-active,
.overlay-leave-active {
  transition: opacity 0.18s ease;
}
.overlay-enter-from,
.overlay-leave-to {
  opacity: 0;
}
</style>
