/**
 * 页面滚动锁。
 * 多层对话框共享一把引用计数锁:
 * - 第一层打开时锁住页面并记录滚动位置, 关闭全部层后精确还原
 * - 中间层的开关不会重置位置
 *
 * 为什么用 position: fixed 而不是 overflow: hidden:
 * Chrome 在给 html/body 设置 overflow:hidden 的同一同步帧就会把 window.scrollY
 * 钳到 0, 导致无论先后都读不到真实阅读位置; position:fixed 配合负 top 不会
 * 改变 window.scrollY 的可读性, 记录与还原都可靠, 同时兼容 iOS Safari。
 */
let count = 0
let lockedScrollY = 0
let lockedPaddingRight = ''
let lockedOverflow = ''
let lockedPosition = ''
let lockedTop = ''
let lockedLeft = ''
let lockedRight = ''
let lockedWidth = ''

export function lockPageScroll(): void {
  count += 1
  if (count > 1) return

  const body = document.body
  // fixed 不会钳制 scrollY, 这里能稳定读到用户真实阅读位置
  lockedScrollY = window.scrollY

  lockedPaddingRight = body.style.paddingRight
  lockedOverflow = body.style.overflow
  lockedPosition = body.style.position
  lockedTop = body.style.top
  lockedLeft = body.style.left
  lockedRight = body.style.right
  lockedWidth = body.style.width

  // 用滚动条宽度补白, 防止内容因滚动条消失而左右跳动
  const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth
  body.style.paddingRight = `${scrollbarWidth}px`
  body.style.overflow = 'hidden'
  body.style.position = 'fixed'
  body.style.top = `-${lockedScrollY}px`
  body.style.left = '0'
  body.style.right = '0'
  body.style.width = '100%'
}

export function unlockPageScroll(): void {
  count = Math.max(0, count - 1)
  if (count > 0) return

  const body = document.body
  const restoreY = lockedScrollY

  body.style.position = lockedPosition
  body.style.top = lockedTop
  body.style.left = lockedLeft
  body.style.right = lockedRight
  body.style.width = lockedWidth
  body.style.overflow = lockedOverflow
  body.style.paddingRight = lockedPaddingRight

  // 先移除 fixed 再滚回, 确保 scrollTo 作用在正常文档流上
  window.scrollTo(0, restoreY)
  lockedScrollY = 0
}

/** 锁定时记录的页面滚动位置, 供演示提示区展示 */
export function getLockedScrollY(): number {
  return lockedScrollY
}
