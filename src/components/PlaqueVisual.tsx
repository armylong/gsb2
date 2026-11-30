import type { Plaque } from '../types'

// 用纯 CSS 形制模拟牌匾外观, 不依赖图片资源
export default function PlaqueVisual({ plaque }: { plaque: Plaque }) {
  return (
    <div className={`plaque-visual ${plaque.shape}`} role="img" aria-label={`${plaque.shape} 形制牌匾`}>
      {plaque.title}
    </div>
  )
}
