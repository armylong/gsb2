import type { SampleImage } from '@/engine/types'

/**
 * 自带的假片段样图: 全部是内联 data URI 的 SVG。
 * 不引用外链, 断网也能校样, 也不把内容发给任何第三方。
 */
function svgDataUri(args: {
  width: number
  height: number
  label: string
  color: string
  accent?: string
}): string {
  const { width, height, label, color } = args
  const accent = args.accent ?? '#ffffff'
  const safeLabel = label
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${safeLabel}"><rect width="${width}" height="${height}" fill="${color}"/><g fill="${accent}" font-family="Helvetica, Arial, sans-serif" text-anchor="middle"><text x="${width / 2}" y="${height / 2 - 4}" font-size="${Math.max(13, Math.round(width / 18))}" font-weight="600">${safeLabel}</text><text x="${width / 2}" y="${height / 2 + 20}" font-size="${Math.max(10, Math.round(width / 38))}" opacity="0.75">${width}×${height}</text></g></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function sampleImage(args: {
  key: string
  width: number
  height: number
  label: string
  color: string
}): SampleImage {
  return {
    ...args,
    dataUri: svgDataUri(args),
  }
}

export const SAMPLE_IMAGES = {
  noteStamp: sampleImage({
    key: 'note-stamp',
    width: 320,
    height: 200,
    label: '便签样图',
    color: '#b4552d',
  }),
  noteStampAlt: sampleImage({
    key: 'note-stamp-alt',
    width: 320,
    height: 200,
    label: '便签样图 · 替换',
    color: '#2f5d50',
  }),
  inviteHall: sampleImage({
    key: 'invite-hall',
    width: 360,
    height: 240,
    label: '会场样图',
    color: '#3c4a7a',
  }),
  inviteHallAlt: sampleImage({
    key: 'invite-hall-alt',
    width: 360,
    height: 240,
    label: '会场样图 · 替换',
    color: '#7a3c58',
  }),
  inviteTable: sampleImage({
    key: 'invite-table',
    width: 360,
    height: 240,
    label: '茶歇样图',
    color: '#6a7f3c',
  }),
  inviteTableAlt: sampleImage({
    key: 'invite-table-alt',
    width: 360,
    height: 240,
    label: '茶歇样图 · 替换',
    color: '#3c6a7f',
  }),
  heroBanner: sampleImage({
    key: 'hero-banner',
    width: 720,
    height: 300,
    label: '主视觉',
    color: '#1f3a5f',
  }),
  heroBannerAlt: sampleImage({
    key: 'hero-banner-alt',
    width: 720,
    height: 300,
    label: '主视觉 · 替换',
    color: '#5f1f3a',
  }),
} as const

export type SampleImageKey = keyof typeof SAMPLE_IMAGES

export const SAMPLE_IMAGE_ENTRIES = Object.entries(SAMPLE_IMAGES) as Array<
  [SampleImageKey, SampleImage]
>
