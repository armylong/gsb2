/**
 * 内容挤压检测：
 * 卡片自身的 scrollWidth 发现不了“按钮内部省略号截断”这类子元素溢出，
 * 因此遍历卡片内所有元素，任何一个出现 scroll 尺寸大于 client 尺寸即判定挤压。
 */
export function detectClip(root: HTMLElement): boolean {
  const overflow = (el: HTMLElement) =>
    el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
  if (overflow(root)) return true
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  let node = walker.currentNode as HTMLElement | null
  while (node) {
    if (overflow(node)) return true
    node = walker.nextNode() as HTMLElement | null
  }
  return false
}
