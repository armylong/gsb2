import type { Usage } from './types'

/**
 * 内置示例小报：故意包含重复引用（山景照片出现两次、裁切方式不同）
 * 和互斥条件（山景照片两套条件无法同时满足两次引用）。
 */
export const SAMPLE_USAGES: Usage[] = [
  { id: 'u1', materialId: 'm-mountain', slot: '头版·主图', cropped: true, attribution: '' },
  { id: 'u2', materialId: 'm-mountain', slot: '二版·插图', cropped: false, attribution: '摄影：王同学' },
  { id: 'u3', materialId: 'm-cat', slot: '头版·角标', cropped: true, attribution: '' },
  { id: 'u4', materialId: 'm-flower', slot: '二版·配图', cropped: false, attribution: '' },
  { id: 'u5', materialId: 'm-poster', slot: '三版·底图', cropped: true, attribution: '校级素材包' },
]

export const SAMPLE_PURPOSE = 'public' as const
