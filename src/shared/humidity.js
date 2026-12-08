// 共用模块: 完整站与嵌入提示都依赖它。
// Vite 会把它拆进共享 chunk —— 同页多个实例只加载一次。

export const HUMIDITY_RANGE = { min: 45, max: 55 }

export function humidityStatus(rh) {
  if (rh < HUMIDITY_RANGE.min) return { level: 'dry', label: '偏干', advice: '建议加湿, 防止面板开裂' }
  if (rh > HUMIDITY_RANGE.max) return { level: 'wet', label: '偏潮', advice: '建议除湿, 防止琴颈变形' }
  return { level: 'ok', label: '适宜', advice: '湿度正常, 保持通风' }
}

export function formatRh(rh) {
  return `${Math.round(rh)}% RH`
}
