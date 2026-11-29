/**
 * 用 Vite 的 SSR 模块加载器在 Node 里跑同一套纯函数引擎,
 * 把"本地样例"渲染成独立 HTML 文件, 方便在没有浏览器的情况下复核。
 *
 * 产出:
 *   samples/自然折行.html   图片关闭 + 替代文案只有自然折行 (可接受)
 *   samples/确实超宽.html   替代文案含不可断长串, 真的顶出栏位
 *   samples/index.html      两个样例的索引
 *
 * 用法: node scripts/render-static-samples.mjs
 */
import { createServer } from 'vite'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
})

try {
  const { inviteDoc } = await server.ssrLoadModule('/src/data/docs.ts')
  const { planLayout, buildSignature } = await server.ssrLoadModule('/src/engine/planner.ts')
  const { themeFor } = await server.ssrLoadModule('/src/engine/themes.ts')
  const { computeFindings } = await server.ssrLoadModule('/src/engine/findings.ts')
  const { MAIL_CSS } = await server.ssrLoadModule('/src/styles/mailStyles.ts')
  const { renderStaticSampleHtml } = await server.ssrLoadModule(
    '/scripts/lib/render-sample.ts',
  )

  const rules = {
    trustOuterFontSize: false,
    backgroundSource: 'inline-only',
    images: 'hide-active',
    stackColumnsOnNarrow: true,
    narrowMinFontScale: false,
    showImageAltWhenHidden: true,
  }

  const cases = [
    {
      file: '自然折行.html',
      title: '自然折行 (可接受)',
      note: '图片关闭后, 左栏替代文案只是折成多行, 没有超出栏宽。这种情况不需要改文案。',
      width: 640,
    },
    {
      file: '确实超宽.html',
      title: '确实超宽 (需要处理)',
      note: '右栏替代文案里有不可断的活动编号长串, 窄栏下真的顶出栏位。',
      width: 320,
    },
  ]

  const outDir = join(process.cwd(), 'samples')
  await mkdir(outDir, { recursive: true })

  const index = []
  for (const item of cases) {
    const env = {
      id: 'A',
      bodyWidthPx: item.width,
      baseFontSizePx: 16,
      theme: 'paper',
      rules,
    }
    const plan = planLayout({
      doc: inviteDoc,
      env,
      theme: themeFor(env.theme),
      revision: 0,
    })
    const measurement = {
      signature: plan.signature,
      source: 'estimate',
      blocks: Object.fromEntries(
        plan.blocks.map((block) => [block.block.id, { ...block.estimated }]),
      ),
      columnOverflowPx: plan.columnOverflowPx,
    }
    const findings = computeFindings({
      windowId: 'A',
      windowLabel: `A 窗 · ${item.width}px`,
      plan,
      measurement,
    })
    const html = renderStaticSampleHtml({
      title: item.title,
      note: item.note,
      plan,
      findings,
      mailCss: MAIL_CSS,
      signature: buildSignature({ docId: inviteDoc.id, revision: 0, env }),
    })
    await writeFile(join(outDir, item.file), html, 'utf8')
    index.push({ file: item.file, title: item.title, note: item.note })
    console.log(`已生成 samples/${item.file}`)
  }

  const indexHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>邮件校样本地样例</title>
<style>body{font-family:-apple-system,'PingFang SC',sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.6;color:#1c2127;background:#eef0f3}
li{margin:12px 0;padding:14px 16px;background:#fff;border:1px solid #d7dbe1;border-radius:12px;list-style:none}
a{font-weight:600;color:#2f6fed}h1{font-size:20px}p{color:#4b5563}</style></head><body>
<h1>邮件校样 · 本地样例</h1>
<p>由 npm run sample:static 生成, 与网页端使用同一套规则引擎; 图片是内联 SVG, 离线可看。</p>
<ul>${index
    .map(
      (item) =>
        `<li><a href="./${encodeURI(item.file)}">${item.title}</a><p>${item.note}</p></li>`,
    )
    .join('')}</ul></body></html>`
  await writeFile(join(outDir, 'index.html'), indexHtml, 'utf8')
  console.log('已生成 samples/index.html')
} finally {
  await server.close()
}
