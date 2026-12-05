<script setup lang="ts">
import Icon from './Icon.vue'
import { store } from '../store/doc'
import { DRILLS, startDrill } from '../practice/drills'

function close(): void {
  store.practiceCenterOpen = false
}
</script>

<template>
  <Teleport to="body">
    <div v-if="store.practiceCenterOpen" class="modal-overlay overlay-enter" @click="close">
      <div class="center-modal modal-enter" role="dialog" aria-modal="true" aria-label="练习中心" @click.stop>
        <header class="modal-head">
          <div>
            <h2><Icon name="target" :size="20" /> 练习中心</h2>
            <p>两个针对本工具关键规则的小练习；开始后会把当前手册重置为专门的练习场景，可随时退出或再练一次。</p>
          </div>
          <button type="button" class="icon-btn" aria-label="关闭" @click="close">
            <Icon name="close" :size="18" />
          </button>
        </header>

        <div class="drill-grid">
          <article v-for="d in DRILLS" :key="d.id" class="drill-card">
            <div class="drill-card__top">
              <span class="drill-card__icon"><Icon name="target" :size="22" /></span>
              <span class="drill-card__no">{{ d.id === 'd1-multi-into-collapsed' ? '练习 01' : '练习 02' }}</span>
            </div>
            <h3>{{ d.title.replace(/^练习[一二]：/, '') }}</h3>
            <p class="drill-card__sub">{{ d.subtitle }}</p>
            <p class="drill-card__goal">{{ d.goal }}</p>
            <div class="drill-card__tags">
              <span v-for="t in d.tags" :key="t" class="tag">{{ t }}</span>
            </div>
            <ul class="drill-card__steps">
              <li v-for="(s, i) in d.steps" :key="s.title">
                <span class="step-num">{{ i + 1 }}</span>{{ s.title }}
              </li>
            </ul>
            <button type="button" class="start-btn" @click="startDrill(d.id)">
              开始练习 <Icon name="arrow-right" :size="15" />
            </button>
          </article>
        </div>

        <footer class="modal-foot">
          <Icon name="info" :size="14" />
          练习中产生的调整同样进入撤销历史；想保留自己的目录，请先「保存」或在练习后「重置手册」。
        </footer>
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

.center-modal {
  width: min(920px, 100%);
  max-height: 88vh;
  overflow-y: auto;
  background: var(--bg);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
}

.modal-head {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 22px 24px 14px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  border-radius: 16px 16px 0 0;
}

.modal-head h2 {
  margin: 0;
  font-size: 19px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-head p {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--ink-faint);
  max-width: 640px;
  line-height: 1.6;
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

.drill-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  padding: 20px 24px;
}

.drill-card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow-sm);
  transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
}

.drill-card:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-md);
  border-color: var(--line-strong);
}

.drill-card__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.drill-card__icon {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: var(--accent-soft);
  color: var(--accent-deep);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.drill-card__no {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
  color: var(--ink-faint);
}

.drill-card h3 {
  margin: 0 0 4px;
  font-size: 16.5px;
}

.drill-card__sub {
  margin: 0 0 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--brand);
}

.drill-card__goal {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-soft);
}

.drill-card__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.tag {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ink-soft);
  background: var(--bg-grid);
  border-radius: 999px;
  padding: 2px 10px;
}

.drill-card__steps {
  list-style: none;
  margin: 0 0 16px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 12.5px;
  color: var(--ink-soft);
}

.drill-card__steps li {
  display: flex;
  align-items: center;
  gap: 8px;
}

.step-num {
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: var(--brand-soft);
  color: var(--brand-deep);
  font-size: 11px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.start-btn {
  margin-top: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border: none;
  border-radius: 10px;
  background: var(--brand);
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  padding: 10px 16px;
  cursor: pointer;
  transition: background 0.12s ease;
}

.start-btn:hover {
  background: var(--brand-deep);
}

.modal-foot {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 12px 24px 18px;
  font-size: 12px;
  color: var(--ink-faint);
}

@media (max-width: 760px) {
  .drill-grid {
    grid-template-columns: 1fr;
  }
}
</style>
