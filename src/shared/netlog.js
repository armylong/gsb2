// 数据请求追踪：每个 chunk 请求一条可订阅记录，探针面板与回放脚本都读它。
// 记录里的 sceneId/lang 直接从 URL 解析，保证“请求对应的场次和语言”可对照。

let reqSeq = 0
export function newReqId() {
  reqSeq += 1
  return `r${Date.now().toString(36)}-${reqSeq}`
}

export function parseChunkUrl(url) {
  const m = /\/data\/scenes\/([^/?#]+)\.([a-z]{2})\.json(?:[?#]|$)/i.exec(url)
  if (!m) return null
  return { sceneId: decodeURIComponent(m[1]), lang: m[2].toLowerCase() }
}

class NetTracer {
  constructor() {
    /** @type {Array<Record<string, any>>} */
    this.records = []
    this._byId = new Map()
    this._listeners = new Set()
  }

  start({ reqId, url }) {
    const meta = parseChunkUrl(url) ?? {}
    const record = {
      seq: this.records.length + 1,
      reqId,
      url: url.replace(location.origin, ''),
      sceneId: meta.sceneId ?? null,
      lang: meta.lang ?? null,
      state: 'pending', // pending | ok | http-error | error | aborted
      status: null,
      bytes: null,
      ms: null,
      applied: null, // 该响应是否上屏（竞态中被新选择取代时为 false）
      note: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    }
    this.records.push(record)
    this._byId.set(reqId, record)
    this._emit(record)
    return record
  }

  update(reqId, patch) {
    const record = this._byId.get(reqId)
    if (!record) return null
    Object.assign(record, patch)
    if (patch.state && patch.state !== 'pending') record.finishedAt = new Date().toISOString()
    this._emit(record)
    return record
  }

  subscribe(fn) {
    this._listeners.add(fn)
    return () => this._listeners.delete(fn)
  }

  _emit(record) {
    for (const fn of this._listeners) {
      try {
        fn({ ...record })
      } catch {
        /* 探针订阅异常不影响主流程 */
      }
    }
  }

  snapshot() {
    return this.records.map((r) => ({ ...r }))
  }
}

export const net = new NetTracer()

// 带追踪的 JSON 获取；不在这里做场次判定，调用方用纪元守卫决定是否上屏。
export async function fetchChunkJSON(url, { reqId, signal } = {}) {
  const rid = reqId ?? newReqId()
  net.start({ reqId: rid, url })
  const t0 = performance.now()
  let res
  try {
    res = await fetch(url, {
      signal,
      cache: 'no-store',
      headers: { 'X-Client-Req-Id': rid, Accept: 'application/json' },
    })
  } catch (err) {
    const aborted = err?.name === 'AbortError'
    net.update(rid, {
      state: aborted ? 'aborted' : 'error',
      ms: Math.round(performance.now() - t0),
      note: aborted ? '请求被新操作取消' : String(err?.message ?? err),
    })
    throw err
  }
  const ms = Math.round(performance.now() - t0)
  if (!res.ok) {
    net.update(rid, { state: 'http-error', status: res.status, ms, note: `HTTP ${res.status}` })
    const err = new Error(`数据请求失败：HTTP ${res.status}`)
    err.status = res.status
    throw err
  }
  let data
  try {
    data = await res.json()
  } catch (err) {
    net.update(rid, { state: 'error', status: res.status, ms, note: '响应不是合法 JSON' })
    throw err
  }
  net.update(rid, { state: 'ok', status: res.status, ms, bytes: JSON.stringify(data).length })
  return { data, reqId: rid }
}
