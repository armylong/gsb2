// 打样纸导出：按固定宽高与裁切起点，把无限花型中被选范围光栅化为独立 PNG
import type { ProofSettings, RepeatParams, UnitDef } from './types'
import { tilesForRect } from './geometry'
import { UNIT_SIZE } from './presets'

export function renderProofCanvas(unit: UnitDef, rep: RepeatParams, proof: ProofSettings, pixelScale = 2): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(proof.width * pixelScale)
  canvas.height = Math.round(proof.height * pixelScale)
  const ctx = canvas.getContext('2d')!
  ctx.scale(pixelScale, pixelScale)

  // 白底（独立图，不带任何预览层）
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, proof.width, proof.height)

  // 花型坐标 -> 打样纸坐标：平移裁切起点
  ctx.translate(-proof.originX, -proof.originY)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  const tiles = tilesForRect(
    rep,
    proof.originX - 1,
    proof.originY - 1,
    proof.originX + proof.width + 1,
    proof.originY + proof.height + 1,
  )

  for (const t of tiles) {
    ctx.save()
    ctx.translate(t.x, t.y)
    ctx.scale(t.sx, t.sy)
    for (const sh of unit.shapes) {
      if (sh.points.length < 2) continue
      ctx.beginPath()
      ctx.moveTo(sh.points[0].x, sh.points[0].y)
      for (let i = 1; i < sh.points.length; i++) ctx.lineTo(sh.points[i].x, sh.points[i].y)
      if (sh.closed) ctx.closePath()
      if (sh.fill) {
        ctx.fillStyle = sh.fill
        ctx.fill()
      }
      ctx.strokeStyle = sh.stroke
      ctx.lineWidth = sh.strokeWidth
      ctx.stroke()
    }
    ctx.restore()
  }

  // 保证只保留被选范围（图只裁外边）
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.globalCompositeOperation = 'source-over'
  return canvas
}

export function downloadProof(unit: UnitDef, rep: RepeatParams, proof: ProofSettings) {
  const canvas = renderProofCanvas(unit, rep, proof)
  canvas.toBlob((blob) => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `huabu-proof-${proof.width}x${proof.height}-at${proof.originX},${proof.originY}.png`
    a.click()
    URL.revokeObjectURL(url)
  }, 'image/png')
}

export { UNIT_SIZE }
