import type { Material } from './types'

/** 生成一张程序假图（SVG data URI） */
function fakeImage(label: string, bg: string, fg: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200">
  <rect width="320" height="200" fill="${bg}"/>
  <circle cx="60" cy="60" r="28" fill="${fg}" opacity="0.6"/>
  <rect x="180" y="110" width="90" height="55" rx="8" fill="${fg}" opacity="0.45"/>
  <text x="160" y="105" font-size="26" text-anchor="middle" fill="${fg}" font-family="sans-serif">${label}</text>
  <text x="160" y="185" font-size="12" text-anchor="middle" fill="${fg}" font-family="sans-serif">课堂练习用假图</text>
</svg>`
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

export const MATERIALS: Material[] = [
  {
    id: 'm-mountain',
    title: '山景照片',
    image: fakeImage('山景', '#cfe8ff', '#1d4e7e'),
    sets: [
      {
        id: 'm-mountain-a',
        source: '图库甲·练习条款',
        allowCrop: true,
        maxScope: 'classroom',
        requireAttribution: false,
        allowMergedCredit: true,
      },
      {
        id: 'm-mountain-b',
        source: '图库乙·练习条款',
        allowCrop: false,
        maxScope: 'public',
        requireAttribution: true,
        allowMergedCredit: false,
      },
    ],
  },
  {
    id: 'm-flower',
    title: '水彩花朵',
    image: fakeImage('花朵', '#ffe0ec', '#a31e5a'),
    sets: [
      {
        id: 'm-flower-a',
        source: '同学手绘·授权条',
        allowCrop: true,
        maxScope: 'board',
        requireAttribution: true,
        allowMergedCredit: true,
      },
    ],
  },
  {
    id: 'm-cat',
    title: '教室里的猫',
    image: fakeImage('猫', '#fff3c4', '#8a6d00'),
    sets: [
      {
        id: 'm-cat-a',
        source: '老师拍摄·课堂条',
        allowCrop: false,
        maxScope: 'classroom',
        requireAttribution: false,
        allowMergedCredit: true,
      },
      {
        id: 'm-cat-b',
        source: '老师拍摄·外借条',
        allowCrop: true,
        maxScope: 'public',
        requireAttribution: true,
        allowMergedCredit: true,
      },
    ],
  },
  {
    id: 'm-poster',
    title: '运动会海报底图',
    image: fakeImage('海报', '#d9f7e3', '#1c7a3f'),
    sets: [
      {
        id: 'm-poster-a',
        source: '校级素材包·条款',
        allowCrop: true,
        maxScope: 'public',
        requireAttribution: true,
        allowMergedCredit: false,
      },
    ],
  },
  {
    id: 'm-map',
    title: '校园导览地图',
    image: fakeImage('地图', '#e6e0ff', '#4b2e91'),
    sets: [
      {
        id: 'm-map-a',
        source: '地理组自制·条款',
        allowCrop: true,
        maxScope: 'board',
        requireAttribution: false,
        allowMergedCredit: true,
      },
    ],
  },
]
