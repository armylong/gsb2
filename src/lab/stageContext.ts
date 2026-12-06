import { ref } from 'vue'

/**
 * 模拟舞台的 DOM 引用，由 LabStage 挂载时写入。
 * 示例页里的 BottomSheet 通过 Teleport 把弹层放进舞台屏幕内，
 * 这样窄屏 / 转屏 / 模拟键盘都在同一个“设备屏幕”坐标系里。
 */
export const stageScreenEl = ref<HTMLElement | null>(null)
export const stageScrollerEl = ref<HTMLElement | null>(null)
