<script setup lang="ts">
import Icon from './Icon.vue'
import { store } from '../store/doc'

const groups = [
  {
    title: '鼠标拖拽',
    icon: 'grip',
    items: [
      '拖动任意普通页行移动单页；先勾选 / Shift+点击选中相邻几页，再拖其中任一页即可整组移动。',
      '落在页行上半 / 下半：插到该页之前 / 之后。',
      '落在章行上下边缘：插到该章之前 / 之后（即两章之间）。',
      '落在章行中部：放入本章章首 / 章尾；悬停折叠章约 0.7 秒会自动展开，可继续对准内部位置。',
      '蓝色指示线 / 绿色整行高亮表示可落点；红色表示会被规则拦截，松手后选区保留并说明规则。',
    ],
  },
  {
    title: '键盘操作',
    icon: 'keyboard',
    items: [
      'Tab 或 ↑ / ↓ 在目录行之间移动焦点；← / → 折叠 / 展开章（展开后 → 进入第一个子项）。',
      'Shift + ↑ / ↓ 连选相邻页面；Space 勾选 / 取消勾选当前页；Enter 展开章或选中页。',
      'Alt + ↑ / ↓ 把当前相邻选区（或焦点页）沿发布顺序移动一格，与拖拽完全等价。',
      '移动完成后焦点停在刚移动的那部分，可继续按 Alt + ↑ / ↓ 连续调整；长目录会自动就近滚动。',
      'Esc 清除选区。',
    ],
  },
  {
    title: '撤销、对比与保存',
    icon: 'undo',
    items: [
      'Ctrl / Cmd + Z 撤销一整组调整（层级、顺序、展开状态、选区一起恢复）；Ctrl / Cmd + Shift + Z 重做。',
      '顶部「对比」可逐组查看前后：紫色标记真正移动的页，灰色「仅改号」保留序号变化但不算移动。',
      'Ctrl / Cmd + S 或「保存到本地」把当前目录写入浏览器；刷新后自动回到保存的状态。',
      '「练习」提供两个引导场景：多选页放入折叠章、误越固定分隔页被规则拦截。',
    ],
  },
  {
    title: '固定规则',
    icon: 'shield',
    items: [
      '开篇页必须在全书最前，紧急联络页必须在全书最后；它们自身不可拖动。',
      '普通章内可能夹着固定分隔页，它把章分成两个内容区，两侧页面不能互相跨越。',
      '任何违反规则的移动都会被阻止：选区不丢失，红色提示会写明是哪一条规则、哪一张固定页。',
    ],
  },
]
</script>

<template>
  <Teleport to="body">
    <div v-if="store.helpOpen" class="modal-overlay overlay-enter" @click="store.helpOpen = false">
      <div class="help-modal modal-enter" role="dialog" aria-modal="true" aria-label="操作说明" @click.stop>
        <header class="modal-head">
          <div>
            <h2><Icon name="keyboard" :size="20" /> 操作与规则说明</h2>
            <p>拖拽与键盘走同一套移动和校验逻辑；所有调整都能撤销、对比和保存。</p>
          </div>
          <button type="button" class="icon-btn" aria-label="关闭" @click="store.helpOpen = false">
            <Icon name="close" :size="18" />
          </button>
        </header>
        <div class="help-body scroll-area">
          <section v-for="g in groups" :key="g.title" class="help-group">
            <h3><Icon :name="g.icon" :size="16" />{{ g.title }}</h3>
            <ul>
              <li v-for="(item, i) in g.items" :key="i">{{ item }}</li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(24, 28, 36, 0.46);
  z-index: 70;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.help-modal {
  width: min(760px, 100%);
  max-height: 86vh;
  background: var(--bg);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal-head {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 24px 14px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}

.modal-head h2 {
  margin: 0;
  font-size: 18px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-head p {
  margin: 5px 0 0;
  font-size: 13px;
  color: var(--ink-faint);
}

.icon-btn {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--ink-soft);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.icon-btn:hover {
  background: var(--bg-grid);
}

.help-body {
  overflow-y: auto;
  padding: 18px 24px 24px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.help-group {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 14px 16px;
}

.help-group h3 {
  margin: 0 0 8px;
  font-size: 14.5px;
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--brand-deep);
}

.help-group ul {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.help-group li {
  font-size: 12.8px;
  line-height: 1.6;
  color: var(--ink-soft);
}

@media (max-width: 720px) {
  .help-body {
    grid-template-columns: 1fr;
  }
}
</style>
