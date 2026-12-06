<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { registerPaper, useDesk, type PageId } from '../stores/useDesk'
import { getSeal } from '../seals'
import SealMark from './SealMark.vue'

const props = withDefaults(
  defineProps<{
    pageId: PageId
    title?: string
    subtitle?: string
    /** grid = 密集页的方格纸 */
    variant?: 'plain' | 'grid'
    minHeight?: number
  }>(),
  { title: '练习纸', subtitle: '印章会真的落在这里', variant: 'plain', minHeight: 460 },
)

const desk = useDesk(props.pageId)
const paperEl = ref<HTMLElement | null>(null)

onMounted(() => registerPaper(props.pageId, paperEl.value))
onBeforeUnmount(() => registerPaper(props.pageId, null))
</script>

<template>
  <section class="paper-card" :class="{ 'paper-card--grid': variant === 'grid' }">
    <header class="paper-card__head">
      <div>
        <h2 class="paper-card__title">{{ title }}</h2>
        <p class="paper-card__subtitle">{{ subtitle }}</p>
      </div>
      <div class="paper-card__count" data-testid="paper-count">
        在场印章 <strong>{{ desk.stamps.filter((s) => !s.removed).length }}</strong>
      </div>
    </header>

    <div
      ref="paperEl"
      class="paper-sheet"
      :class="`paper-sheet--${variant}`"
      :style="{ minHeight: `${minHeight}px` }"
      :data-testid="`paper-${pageId}`"
      :aria-label="`${title}，已盖 ${desk.stamps.filter((s) => !s.removed).length} 枚印章`"
    >
      <div v-if="desk.stamps.every((s) => s.removed)" class="paper-sheet__empty">
        <div class="paper-sheet__empty-mark">印</div>
        <p>纸上还是空的</p>
        <p class="paper-sheet__empty-hint">单击「盖章」按钮落一枚样章；长按选个章名再盖</p>
      </div>

      <div
        v-for="m in desk.stamps.filter((s) => !s.removed)"
        :key="m.id"
        class="stamp-mark"
        :data-stamp-id="m.id"
        :data-station-id="m.stationId"
        :data-seal-id="m.sealId"
        :style="{
          left: `${m.rx * 100}%`,
          top: `${m.ry * 100}%`,
          '--stamp-rot': `${m.rotation}deg`,
          '--stamp-scale': `${m.scale}`,
        }"
        :title="`${m.stationLabel} · ${m.sealName} · ${m.id}`"
      >
        <SealMark :seal="getSeal(m.sealId)" :size="variant === 'grid' ? 64 : 84" :rotate="m.rotation" :ink="0.9" />
        <span class="stamp-mark__meta">{{ m.stationLabel }} · #{{ m.gestureId ?? 'kbd' }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.paper-card {
  background: #efe3cf;
  border: 1px solid #ddc9a8;
  border-radius: 20px;
  padding: 16px;
  box-shadow: 0 10px 30px rgba(80, 55, 30, 0.12);
}

.paper-card__head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 6px 12px;
}

.paper-card__title {
  margin: 0;
  font-size: 19px;
  font-weight: 900;
  color: #4a2f22;
  letter-spacing: 0.08em;
}

.paper-card__subtitle {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: #8a6a4c;
}

.paper-card__count {
  flex: none;
  font-size: 12.5px;
  color: #7a5236;
  background: #fff8ec;
  border: 1px solid #e0cdb2;
  border-radius: 999px;
  padding: 6px 12px;
}

.paper-card__count strong {
  font-size: 16px;
  color: #c0392b;
}

.paper-sheet {
  position: relative;
  width: 100%;
  border-radius: 12px;
  background:
    radial-gradient(circle at 18% 12%, rgba(255, 255, 255, 0.9), rgba(255, 255, 255, 0) 60%),
    #fffdf6;
  border: 1px solid #e6d8bf;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.6), 0 4px 14px rgba(90, 65, 40, 0.08);
  overflow: hidden;
}

.paper-sheet--plain {
  background-image:
    linear-gradient(rgba(160, 120, 80, 0.08) 1px, transparent 1px),
    linear-gradient(90deg, rgba(160, 120, 80, 0.08) 1px, transparent 1px),
    radial-gradient(circle at 18% 12%, rgba(255, 255, 255, 0.9), rgba(255, 255, 255, 0) 60%),
    #fffdf6;
  background-size: 28px 28px, 28px 28px, auto, auto;
}

.paper-sheet--grid {
  background-image:
    linear-gradient(rgba(31, 97, 141, 0.12) 1px, transparent 1px),
    linear-gradient(90deg, rgba(31, 97, 141, 0.12) 1px, transparent 1px),
    #fffdf6;
  background-size: 24px 24px, 24px 24px, auto;
}

.paper-sheet__empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: #b39a7c;
  text-align: center;
  padding: 24px;
}

.paper-sheet__empty-mark {
  width: 64px;
  height: 64px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed #cdb491;
  border-radius: 14px;
  font-size: 30px;
  font-weight: 900;
  font-family: 'Songti SC', 'SimSun', serif;
  margin-bottom: 6px;
}

.paper-sheet__empty p {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
}

.paper-sheet__empty-hint {
  font-size: 12px !important;
  font-weight: 500 !important;
}

.stamp-mark {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  transform: translate(-50%, -50%) scale(var(--stamp-scale, 1)) rotate(var(--stamp-rot, 0deg));
  transform-origin: center;
  animation: stamp-drop 0.32s cubic-bezier(0.2, 1.4, 0.4, 1) both;
  pointer-events: none;
  z-index: 1;
}

@keyframes stamp-drop {
  0% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(calc(var(--stamp-scale, 1) * 1.9)) rotate(var(--stamp-rot, 0deg));
  }
  60% {
    opacity: 1;
  }
  100% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(var(--stamp-scale, 1)) rotate(var(--stamp-rot, 0deg));
  }
}

.stamp-mark__meta {
  font-size: 9.5px;
  font-weight: 700;
  color: rgba(74, 47, 34, 0.55);
  background: rgba(255, 253, 246, 0.75);
  border-radius: 6px;
  padding: 0 5px;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .stamp-mark {
    animation: none;
  }
}
</style>
