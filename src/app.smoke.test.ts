// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { createApp } from 'vue'
import App from './App.vue'

describe('App 挂载冒烟（happy-dom）', () => {
  it('渲染顶栏、三份稿件、示例标注与同事差异面板', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp(App)
    app.mount(host)
    await nextTick()
    await new Promise((r) => setTimeout(r, 60))
    await nextTick()

    const text = host.textContent ?? ''
    expect(text).toContain('戏社读音标注台')
    expect(text).toContain('《灯下同名》社团角色名单')
    expect(text).toContain('《月下茶社》第一幕 · 台词')
    expect(text).toContain('《同名》第二幕 · 排练场')
    // 右侧预览（首个段落 p-cast-lindaiyu）渲染 ruby 注音
    const rubies = host.querySelectorAll('ruby')
    expect(rubies.length).toBeGreaterThanOrEqual(1)
    expect(text).toContain('Lín Dàiyù')
    // 首个段落的同事建议差异默认展开，能看到分写版读音
    expect(text).toContain('Lín Dài Yù')
    // 顶栏待确认计数初始为 0
    expect(host.querySelector('.badge-count')).toBeNull()

    app.unmount()
    host.remove()
  })
})
