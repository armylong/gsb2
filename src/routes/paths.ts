// 集中管理路径, 页面之间跳转只引用这些 helper, 避免手写字符串拼错
import type { ViewMode } from '../state/displaySettings'

export const homePath = () => '/'

export const zonePath = (zoneId: string, view?: ViewMode | null) =>
  view ? `/zones/${zoneId}?view=${view}` : `/zones/${zoneId}`

export const plaquePath = (plaqueId: string) => `/plaques/${plaqueId}`

export const comparePath = (aId: string, bId: string) =>
  `/compare/${encodeURIComponent(aId)}/${encodeURIComponent(bId)}`

export function absoluteHref(path: string): string {
  return `${window.location.origin}${path}`
}
