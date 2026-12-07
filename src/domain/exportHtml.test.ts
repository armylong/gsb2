import { describe, expect, it } from 'vitest'
import { exportStandaloneHtml } from './exportHtml'
import { presetRunningStitch, presetTwoThreads } from './presets'

describe('导出双面路线图', () => {
  it('文档包含正反两块 SVG 和每根线的顺序表', () => {
    const project = presetRunningStitch()
    const html = exportStandaloneHtml(project)
    expect(html).toContain('正面视图')
    expect(html).toContain('反面视图')
    expect(html).toContain('已左右镜像')
    expect(html).toContain('逐针顺序表')
    expect(html.match(/<svg/g)).toHaveLength(2)
    // 13 针都要在顺序表里出现
    for (let i = 1; i <= 13; i++) {
      expect(html).toContain(`<td>${i}</td>`)
    }
  })

  it('扎结与冲突在导出文档里可读', () => {
    const html = exportStandaloneHtml(presetTwoThreads())
    expect(html).toContain('扎结记录')
    expect(html).toContain('结@12')
    expect(html).toContain('待处理的正反面衔接')
    expect(html).toContain('第2次')
  })
})
