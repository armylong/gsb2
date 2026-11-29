/**
 * 命令行核对单 (Markdown)。
 *
 * 覆盖本地样例里必须存在的两种情况:
 *  - 替代文案自然折行 (可接受);
 *  - 替代文案确实超宽 (需要处理)。
 * 同时输出一段双栏横向溢出的对照, 用来说明"主动关闭图片不算故障"。
 *
 * 与网页端共用 src/engine 的同一套规划器与判定函数。
 *
 * 用法: node scripts/render-checklist-md.mjs [输出路径]
 *       默认写到 checklist.md
 */
import { createServer } from 'vite'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
})

const BASE_RULES = {
  trustOuterFontSize: false,
  backgroundSource: 'inline-only',
  images: 'show',
  stackColumnsOnNarrow: true,
  narrowMinFontScale: false,
  showImageAltWhenHidden: true,
}

function env(overrides) {
  return {
    id: 'A',
    bodyWidthPx: 320,
    baseFontSizePx: 16,
    theme: 'paper',
    ...overrides,
    rules: { ...BASE_RULES, ...(overrides.rules ?? {}) },
  }
}

try {
  const { inviteDoc, ctaDoc } = await server.ssrLoadModule('/src/data/docs.ts')
  const { planLayout } = await server.ssrLoadModule('/src/engine/planner.ts')
  const { themeFor } = await server.ssrLoadModule('/src/engine/themes.ts')
  const { computeFindings } = await server.ssrLoadModule('/src/engine/findings.ts')
  const { buildReport } = await server.ssrLoadModule('/src/engine/report.ts')
  const { renderChecklistMarkdown } = await server.ssrLoadModule(
    '/scripts/lib/checklist-md.ts',
  )

  function plan(doc, reading) {
    return planLayout({
      doc,
      env: reading,
      theme: themeFor(reading.theme),
      revision: 0,
    })
  }

  function measurementOf(layout) {
    return {
      signature: layout.signature,
      source: 'estimate',
      blocks: Object.fromEntries(
        layout.blocks.map((block) => [block.block.id, { ...block.estimated }]),
      ),
      columnOverflowPx: layout.columnOverflowPx,
    }
  }

  // "自然折行"样例要把长编号去掉, 否则同一个文档里也带着"确实超宽",
  // 两个结论会混在一起说不清。
  const naturalDoc = JSON.parse(JSON.stringify(inviteDoc))
  for (const block of naturalDoc.blocks) {
    if (block.id === 'invite-right') {
      block.imageAlt = '茶歇区样图, 二层露台, 从东侧门入场'
    }
  }

  const scenarios = [
    {
      key: '自然折行',
      doc: naturalDoc,
      reading: env({ bodyWidthPx: 640, rules: { images: 'hide-active' } }),
    },
    {
      key: '确实超宽',
      doc: inviteDoc,
      reading: env({ bodyWidthPx: 320, rules: { images: 'hide-active' } }),
    },
    {
      key: '双栏横向溢出',
      doc: inviteDoc,
      reading: env({ bodyWidthPx: 320, rules: { stackColumnsOnNarrow: false } }),
    },
    {
      key: '按钮换行',
      doc: ctaDoc,
      reading: env({ bodyWidthPx: 320, rules: { trustOuterFontSize: true, narrowMinFontScale: true } }),
    },
    {
      // 用带主视觉的版型: 主视觉只有图片, 关图且不展示替代文案时会整块消失。
      key: '关图后整块消失',
      doc: ctaDoc,
      reading: env({
        bodyWidthPx: 320,
        rules: { images: 'hide-active', showImageAltWhenHidden: false },
      }),
    },
  ]

  const report = buildReport({
    title: '邮件阅读环境核对单 · 本地样例',
    modeLabel: '示例 (无需浏览器)',
    revision: 0,
    doc: naturalDoc,
    windows: scenarios.slice(0, 2).map((item, index) => ({
      windowId: index === 0 ? 'A' : 'B',
      sourceLabel: `${item.key} · ${item.doc.id}`,
      plan: plan(item.doc, item.reading),
      measurement: measurementOf(plan(item.doc, item.reading)),
      hiddenBlockIds: new Set(),
    })),
  })

  const extras = scenarios.slice(2).map((item) => {
    const layout = plan(item.doc, item.reading)
    const measurement = measurementOf(layout)
    return {
      key: item.key,
      plan: layout,
      measurement,
      findings: computeFindings({
        windowId: 'A',
        windowLabel: `${item.key} · ${layout.bodyWidthPx}px`,
        plan: layout,
        measurement,
      }),
    }
  })

  const markdown = renderChecklistMarkdown({ report, extras })
  const target = resolve(process.argv[2] ?? 'checklist.md')
  await writeFile(target, markdown, 'utf8')
  console.log(`已写入 ${target}`)
} finally {
  await server.close()
}
