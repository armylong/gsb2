<script setup lang="ts">
import { computed } from 'vue'
import { locatePage, type Volume } from '../lib/imposition'

const props = defineProps<{
  volumes: Volume[]
  page: number | null
  direction: 'ltr' | 'rtl'
  flipAxis: 'vertical' | 'horizontal'
}>()

const loc = computed(() => (props.page == null ? null : locatePage(props.volumes, props.page)))
</script>

<template>
  <div class="locator">
    <h3>页面定位 {{ page != null ? `· 逻辑第 ${page} 页` : '· 未选择' }}</h3>
    <div v-if="loc" class="loc-grid">
      <div class="loc-item">
        <div class="k">所在册</div>
        <div class="v">第 {{ loc.volume + 1 }} 册</div>
      </div>
      <div class="loc-item">
        <div class="k">所在纸张</div>
        <div class="v">第 {{ loc.sheetIndex + 1 }} 张(外→内)</div>
      </div>
      <div class="loc-item">
        <div class="k">哪一面</div>
        <div class="v">{{ loc.side === 'front' ? '正面' : '反面(翻纸后)' }}</div>
      </div>
      <div class="loc-item">
        <div class="k">展开位置</div>
        <div class="v">{{ loc.position === 'left' ? '左半版' : '右半版' }}</div>
      </div>
      <div class="loc-item">
        <div class="k">靠中缝方向</div>
        <div class="v">面板{{ loc.gutterEdge === 'left' ? '左边' : '右边' }}靠书脊</div>
      </div>
      <div class="loc-item">
        <div class="k">朝向</div>
        <div class="v">{{ loc.orientationDeg === 0 ? '箭头朝上' : '箭头朝下(180°)' }}</div>
      </div>
      <div class="loc-item">
        <div class="k">翻纸方式</div>
        <div class="v">{{ flipAxis === 'vertical' ? '竖翻(翻长边)' : '横翻(翻短边)' }}</div>
      </div>
      <div class="loc-item">
        <div class="k">阅读方向</div>
        <div class="v">{{ direction === 'ltr' ? '左翻(书脊在左)' : '右翻(书脊在右)' }}</div>
      </div>
    </div>
    <p v-else class="hint">在展开图或翻页预览中点任意内页编号查看定位。</p>
  </div>
</template>
