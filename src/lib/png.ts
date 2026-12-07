/**
 * 导出 / 读回样张 PNG。
 *
 * 导出的是打印机像素栅格本身：白底、黑条、两端留白，没有页面上的标尺、定位框、
 * 选中高亮等检查标记。规格信息写进 PNG 的 tEXt 块（键 ProofSpec），
 * 并在 pHYs 块里记录打印精度，按 100% 打印出来就是标签的物理尺寸。
 * 重新导入时先读规格，再按规格重建栅格与导入像素逐点比对，确保条纹和留白一致。
 */

export interface ProofMeta {
  version: 1
  code: string
  widthMm: number
  dpi: number
  marginMm: number
  labelWidthPx: number
  labelHeightPx: number
}

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const KEYWORD = 'ProofSpec'

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type)
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(typeBytes, 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

function textChunk(keyword: string, text: string): Uint8Array {
  // tEXt: keyword \0 text，均为 Latin-1；本工具的规格 JSON 只用 ASCII
  const kw = new TextEncoder().encode(keyword)
  const body = new TextEncoder().encode(text)
  const data = new Uint8Array(kw.length + 1 + body.length)
  data.set(kw, 0)
  data[kw.length] = 0
  data.set(body, kw.length + 1)
  return chunk('tEXt', data)
}

function physChunk(dpi: number): Uint8Array {
  const perMetre = Math.round(dpi / 0.0254)
  const data = new Uint8Array(9)
  const view = new DataView(data.buffer)
  view.setUint32(0, perMetre)
  view.setUint32(4, perMetre)
  view.setUint8(8, 1)
  return chunk('pHYs', data)
}

/** 在 IHDR 之后插入规格块与物理尺寸块，返回新的 PNG 字节。 */
export function embedProofMeta(png: ArrayBuffer, meta: ProofMeta): Uint8Array {
  const bytes = new Uint8Array(png)
  if (bytes.length < 8 || !SIGNATURE.every((b, i) => bytes[i] === b)) {
    throw new Error('不是有效的 PNG 文件')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ihdrLength = view.getUint32(8)
  const insertAt = 8 + 12 + ihdrLength // 签名 + IHDR 长度/类型/数据/CRC

  const extras = [textChunk(KEYWORD, JSON.stringify(meta)), physChunk(meta.dpi)]
  const totalExtra = extras.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(bytes.length + totalExtra)
  out.set(bytes.subarray(0, insertAt), 0)
  let cursor = insertAt
  for (const part of extras) {
    out.set(part, cursor)
    cursor += part.length
  }
  out.set(bytes.subarray(insertAt), cursor)
  return out
}

/** 从 PNG 的 tEXt 块里读出规格；不是本工具导出的文件则返回 null。 */
export function readProofMeta(png: ArrayBuffer): ProofMeta | null {
  const bytes = new Uint8Array(png)
  if (bytes.length < 8 || !SIGNATURE.every((b, i) => bytes[i] === b)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    const dataStart = offset + 8
    if (dataStart + length + 4 > bytes.length) break
    if (type === 'tEXt') {
      const data = bytes.subarray(dataStart, dataStart + length)
      const nul = data.indexOf(0)
      if (nul > 0) {
        const keyword = String.fromCharCode(...data.subarray(0, nul))
        if (keyword === KEYWORD) {
          const json = String.fromCharCode(...data.subarray(nul + 1))
          try {
            const meta = JSON.parse(json) as ProofMeta
            if (meta && meta.version === 1 && typeof meta.code === 'string') return meta
          } catch {
            return null
          }
        }
      }
    }
    offset = dataStart + length + 4
    if (type === 'IEND') break
  }
  return null
}

/** 读取 PNG 的物理尺寸（像素/米），用于显示导入文件宣称的打印精度。 */
export function readPngDpi(png: ArrayBuffer): number | null {
  const bytes = new Uint8Array(png)
  if (bytes.length < 8) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    const dataStart = offset + 8
    if (type === 'pHYs' && length >= 9 && dataStart + length + 4 <= bytes.length) {
      const perMetre = view.getUint32(dataStart)
      return perMetre * 0.0254
    }
    offset = dataStart + length + 4
    if (type === 'IEND') break
  }
  return null
}

/** 读出 PNG 画布的像素（给浏览器环境用；测试里不依赖）。 */
export function rasterToImageData(layout: {
  raster: Uint8Array
  labelWidthPx: number
  labelHeightPx: number
}): ImageData {
  const { raster, labelWidthPx, labelHeightPx } = layout
  const data = new Uint8ClampedArray(labelWidthPx * labelHeightPx * 4)
  for (let i = 0; i < raster.length; i++) {
    const value = raster[i] === 0 ? 0 : 255
    const p = i * 4
    data[p] = value
    data[p + 1] = value
    data[p + 2] = value
    data[p + 3] = 255
  }
  return new ImageData(data, labelWidthPx, labelHeightPx)
}

/** 生成可下载的 PNG 字节。 */
export async function buildProofPng(layout: {
  raster: Uint8Array
  labelWidthPx: number
  labelHeightPx: number
}, meta: ProofMeta): Promise<Uint8Array> {
  const canvas = document.createElement('canvas')
  canvas.width = layout.labelWidthPx
  canvas.height = layout.labelHeightPx
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持画布导出')
  ctx.putImageData(rasterToImageData(layout), 0, 0)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('PNG 编码失败')
  return embedProofMeta(await blob.arrayBuffer(), meta)
}

/** 把 PNG 解码成像素，供导入核对。用 <img> 解码比 createImageBitmap 在旧浏览器上更稳。 */
export async function pngToRaster(png: ArrayBuffer): Promise<{
  width: number
  height: number
  raster: Uint8Array
}> {
  const url = URL.createObjectURL(new Blob([png], { type: 'image/png' }))
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('PNG 解码失败'))
      el.src = url
    })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('PNG 尺寸为 0')
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('浏览器不支持画布读取')
    ctx.drawImage(image, 0, 0)
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const raster = new Uint8Array(canvas.width * canvas.height)
    for (let i = 0; i < raster.length; i++) {
      const p = i * 4
      const brightness = (imageData.data[p] + imageData.data[p + 1] + imageData.data[p + 2]) / 3
      const opaque = imageData.data[p + 3] > 127
      raster[i] = opaque && brightness < 128 ? 0 : 1
    }
    return { width: canvas.width, height: canvas.height, raster }
  } finally {
    URL.revokeObjectURL(url)
  }
}
