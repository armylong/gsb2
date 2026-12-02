<script setup lang="ts">
import { computed } from 'vue'
import type { Annotation } from '../core/types'
import { buildSegments } from '../core/marks'

const props = defineProps<{
  text: string
  annotations: Array<Pick<Annotation, 'id' | 'start' | 'end' | 'cover' | 'reading'>>
  showReadings: boolean
}>()

const emit = defineEmits<{ (e: 'locate', annId: string): void }>()

const segments = computed(() => buildSegments(props.text, props.annotations))
</script>

<template>
  <p class="ruby-preview" :class="{ 'hide-rt': !showReadings }">
    <template v-for="seg in segments" :key="seg.key">
      <ruby
        v-if="seg.reading"
        class="mk"
        :data-ann-id="seg.annId"
        :title="`点击在左侧定位「${seg.text}」`"
        @click="seg.annId && emit('locate', seg.annId)"
      >{{ seg.text }}<rt>{{ seg.reading }}</rt></ruby>
      <span v-else>{{ seg.text }}</span>
    </template>
  </p>
</template>
