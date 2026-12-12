// 从 data/source.mjs 生成运行期数据：
//   src/data/program.json                 前场页冷开唯一需要的节目单 + 当前提示
//   src/data/scenes/<sceneId>.<lang>.json 联排展开某场次某语言时才请求的注释 chunk
// 两种语言的行 id 完全一致（source 中每条 [id, speaker, zh, en] 拆成两份）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourceUrl = pathToFileURL(path.join(root, 'data', 'source.mjs')).href
const { festival, cue, scenes } = await import(sourceUrl)

const outData = path.join(root, 'src', 'data')
const outScenes = path.join(outData, 'scenes')
fs.rmSync(outScenes, { recursive: true, force: true })
fs.mkdirSync(outScenes, { recursive: true })

const generatedAt = new Date().toISOString()

const program = {
  ...festival,
  generatedAt,
  cue,
  sceneCount: scenes.length,
  scenes: scenes.map((s) => ({
    id: s.id,
    order: s.order,
    time: s.time,
    end: s.end,
    durationMin: s.durationMin,
    kind: s.kind,
    title: s.title,
    titleEn: s.titleEn,
    langs: [...s.langs],
    lineCount: s.lines.length,
    cue: s.cue,
  })),
}
fs.writeFileSync(path.join(outData, 'program.json'), JSON.stringify(program, null, 2) + '\n')

let chunks = 0
for (const s of scenes) {
  for (const lang of ['zh', 'en']) {
    if (!s.langs.includes(lang)) continue // 缺译语言不生成 chunk，服务器自然 404
    const chunk = {
      sceneId: s.id,
      lang,
      langName: lang === 'zh' ? '中文' : 'English',
      order: s.order,
      title: lang === 'zh' ? s.title : s.titleEn,
      titleLocal: s.title,
      updatedAt: generatedAt,
      version: `r${s.order}-${lang}`,
      lines: s.lines.map(([id, speaker, zh, en]) => ({
        id,
        speaker,
        text: lang === 'zh' ? zh : en,
      })),
    }
    fs.writeFileSync(
      path.join(outScenes, `${s.id}.${lang}.json`),
      JSON.stringify(chunk, null, 2) + '\n',
    )
    chunks++
  }
}

// 一致性自检：每个双语场次的 zh/en 行 id 集合必须相同
for (const s of scenes) {
  if (s.langs.length !== 2) continue
  const ids = s.lines.map(([id]) => id)
  const zh = JSON.parse(fs.readFileSync(path.join(outScenes, `${s.id}.zh.json`), 'utf8')).lines.map((l) => l.id)
  const en = JSON.parse(fs.readFileSync(path.join(outScenes, `${s.id}.en.json`), 'utf8')).lines.map((l) => l.id)
  if (JSON.stringify(zh) !== JSON.stringify(ids) || JSON.stringify(en) !== JSON.stringify(ids)) {
    throw new Error(`行 id 对齐失败: ${s.id}`)
  }
}

const kb = (p) => (fs.statSync(p).size / 1024).toFixed(1)
console.log(`program.json ${kb(path.join(outData, 'program.json'))} KiB`)
console.log(`scene chunks: ${chunks} 个 -> src/data/scenes/`)
for (const s of scenes) {
  for (const lang of s.langs) {
    const f = path.join(outScenes, `${s.id}.${lang}.json`)
    console.log(`  ${path.relative(root, f)}  ${kb(f)} KiB  ${s.lines.length} lines`)
  }
}
