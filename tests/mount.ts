import { createApp, nextTick, type Component } from 'vue'

/** 极简挂载工具：jsdom 下挂载组件并提供常用交互 */
export function mount(component: Component) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(component)
  app.mount(container)

  async function click(root: HTMLElement, selector: string): Promise<void> {
    const el = root.querySelector(selector) as HTMLElement | null
    if (!el) throw new Error(`element not found: ${selector}`)
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }

  async function change(el: HTMLSelectElement, value: string): Promise<void> {
    el.value = value
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  return { app, container, nextTick, click, change }
}
