// 导出冒烟测试：纯函数生成独立小样与阅读清单，落盘后校验关键内容
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { INITIAL_ASSETS, INITIAL_CARDS } from '../src/data/mock.ts'
import { buildReadingList, buildStandaloneHtml } from '../src/lib/export.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name}`)
  else {
    failures++
    console.error(`  ✗ ${name} ${detail}`)
  }
}

const dir = fs.mkdtempSync(join(tmpdir(), 'a11y-export-'))
const htmlPath = join(dir, 'sample.html')
const txtPath = join(dir, 'list.txt')
const html = buildStandaloneHtml(INITIAL_CARDS, INITIAL_ASSETS)
const txt = buildReadingList(INITIAL_CARDS, INITIAL_ASSETS)
fs.writeFileSync(htmlPath, html)
fs.writeFileSync(txtPath, '﻿' + txt)

console.log('输出目录:', dir)

console.log('\n— 独立小样 HTML —')
check('是完整 HTML 文档', html.startsWith('<!doctype html>') && html.includes('</html>'))
check('内联样式、零外部依赖', !/(src|href)="https?:\/\//.test(html))
check('包含全部 9 张卡片', (html.match(/class="card"/g) ?? []).length === 9)
check('内联了 SVG 知识图（data: 图片）', html.includes('data:image/svg+xml'))
check('自带练习①空按钮说明', html.includes('按钮名字意外变空') && html.includes('空名称'))
check('自带练习②图注读两次说明', html.includes('被读两次'))
check('阅读清单含双读高亮样式 dup', html.includes('class="dup"'))
check('问题区列出双读', html.includes('被朗读了 2 遍'))
check('响应式窄屏媒体查询', html.includes('@media'))
check('悬空引用占位名出现', html.includes('缺失素材：a-removed'))

console.log('\n— 阅读顺序清单 TXT —')
const reread = fs.readFileSync(txtPath, 'utf-8')
check('BOM 与中文可读', reread.includes('阅读顺序清单'))
check('条目按序号排列', reread.includes('01.') && reread.includes('09.'))
check('标注来源类型', reread.includes('素材共用说明') && reread.includes('图注') && reread.includes('链接/按钮名'))
check('装饰图跳过被记录', reread.includes('装饰图，跳过不读'))
check('空名称被记录', reread.includes('空名称'))
check('图加载失败被记录', reread.includes('图加载失败'))

console.log(failures ? `\n${failures} 项失败` : '\n全部通过')
process.exit(failures ? 1 : 0)
