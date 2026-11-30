import type {
  Confirmation,
  ExpiryInfo,
  HandoverRecord,
  ListVersion,
  RemapDetail,
  SourceSnapshot,
} from './types'
import { changedFields, fingerprintRecord, sideLabel } from './record'
import { deepClone } from './clone'

export interface VersionSet {
  outgoing: ListVersion
  incoming: ListVersion
}

function locateById(version: ListVersion, id: string): HandoverRecord | undefined {
  return version.records.find((record) => record.id === id)
}

/**
 * 只按稳定 id 找回来源：行号在修订里会重排，按行号匹配会把一条记录错认成另一条。
 * 找不到即视为该来源已被删除。
 */
export function resolveSource(version: ListVersion, snapshot: SourceSnapshot): HandoverRecord | undefined {
  return locateById(version, snapshot.record.id)
}

interface ReconcileResult {
  snapshot: SourceSnapshot | null
  expiry: ExpiryInfo | null
  remaps: RemapDetail[]
}

function reconcileSource(
  version: ListVersion,
  side: SourceSnapshot['side'],
  snapshot: SourceSnapshot,
): ReconcileResult {
  const remaps: RemapDetail[] = []
  const found = resolveSource(version, snapshot)
  if (!found) {
    return {
      snapshot: snapshot,
      remaps,
      expiry: {
        kind: 'deleted',
        details: [
          {
            kind: 'deleted',
            side,
            code: snapshot.record.code,
            name: snapshot.record.name,
            changes: [],
          },
        ],
      },
    }
  }

  // 内容未变但行号被重排：保留确认，只记录行号对应关系。
  if (found.code !== snapshot.record.code) {
    remaps.push({ side, fromCode: snapshot.record.code, toCode: found.code })
  }

  const storedFingerprint = fingerprintRecord(snapshot.record)
  const liveFingerprint = fingerprintRecord(found)
  if (storedFingerprint !== liveFingerprint) {
    const changes = changedFields(snapshot.record, found)
    // 保留原快照，便于对照「确认时的样子」与「现在的样子」；回到原版本后过期可自动消失。
    return {
      snapshot,
      remaps,
      expiry: {
        kind: 'modified',
        details: [
          {
            kind: 'modified',
            side,
            code: found.code,
            name: found.name,
            changes,
          },
        ],
      },
    }
  }

  return {
    snapshot: { side, record: deepClone(found), fingerprint: liveFingerprint },
    remaps,
    expiry: null,
  }
}

function mergeExpiry(list: ExpiryInfo[]): ExpiryInfo | null {
  if (list.length === 0) return null
  return {
    kind: list.some((entry) => entry.kind === 'deleted') ? 'deleted' : 'modified',
    details: list.flatMap((entry) => entry.details),
  }
}

/**
 * 载入新版本后重算所有确认组：
 * - 来源仍在且内容未变 → 保留确认；
 * - 来源仍在但字段被改 → 显示「过期待重审」，并刷新为当前记录；
 * - 来源被删 → 过期待重审，保留原快照以备核对。
 */
export function reconcileConfirmations(
  confirmations: readonly Confirmation[],
  versions: VersionSet,
): Confirmation[] {
  return confirmations.map((confirmation) => {
    const out = reconcileSource(versions.outgoing, 'outgoing', confirmation.outgoing)
    const incomingResults = confirmation.incoming.map((snapshot) =>
      reconcileSource(versions.incoming, 'incoming', snapshot),
    )
    const expiry = mergeExpiry(
      [out.expiry, ...incomingResults.map((result) => result.expiry)].filter(
        (entry): entry is ExpiryInfo => entry !== null,
      ),
    )
    const remaps = [...out.remaps, ...incomingResults.flatMap((result) => result.remaps)]
    return {
      ...confirmation,
      outgoing: out.snapshot ?? confirmation.outgoing,
      incoming: incomingResults.map((result, index) => result.snapshot ?? confirmation.incoming[index]),
      status: expiry ? 'expired' : 'active',
      expiry,
      remaps,
    }
  })
}

/** 过期详情的一句话摘要，界面与测试共用同一段文案。 */
export function sourceStatusText(confirmation: Confirmation): string {
  if (confirmation.status === 'active') {
    return confirmation.remaps.length > 0 ? '已重映射' : '有效'
  }
  const expiry = confirmation.expiry
  if (!expiry) return '过期待重审'
  const deleted = expiry.details.filter((detail) => detail.kind === 'deleted')
  const modified = expiry.details.filter((detail) => detail.kind === 'modified')
  const parts: string[] = []
  if (modified.length > 0) {
    parts.push(
      `字段被改：${modified
        .map(
          (detail) =>
            `${sideLabel(detail.side)} ${detail.code}（${detail.changes.map((change) => change.label).join('、')}）`,
        )
        .join('；')}`,
    )
  }
  if (deleted.length > 0) {
    parts.push(`来源被删：${deleted.map((detail) => `${sideLabel(detail.side)} ${detail.code}`).join('；')}`)
  }
  return `过期待重审 — ${parts.join(' | ')}`
}
