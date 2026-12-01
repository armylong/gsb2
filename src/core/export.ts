import type { Decision, ReviewState } from '../core/types'

export interface ExportPayload {
  corpusVersion: string
  exportedAt: string
  decisions: Decision[]
  paragraphs: {
    paragraphId: string
    sectionId: string
    sectionType: string
    sectionTitle: string
    paragraphTitle: string
    text: string
    decisionIds: string[]
  }[]
  undoBatches: number
}

export function buildExport(
  corpusVersion: string,
  paragraphs: {
    id: string
    sectionId: string
    sectionType: string
    sectionTitle: string
    title: string
    text: string
  }[],
  state: ReviewState,
  exportedAt: string,
): ExportPayload {
  return {
    corpusVersion,
    exportedAt,
    decisions: state.decisions.map((decision) => ({
      ...decision,
      anchor: { ...decision.anchor },
    })),
    paragraphs: paragraphs.map((paragraph) => {
      const paragraphDecisions = state.decisions.filter(
        (decision) => decision.paragraphId === paragraph.id,
      )
      return {
        paragraphId: paragraph.id,
        sectionId: paragraph.sectionId,
        sectionType: paragraph.sectionType,
        sectionTitle: paragraph.sectionTitle,
        paragraphTitle: paragraph.title,
        text: state.texts[paragraph.id] ?? paragraph.text,
        decisionIds: paragraphDecisions.map((decision) => decision.id),
      }
    }),
    undoBatches: state.undo.length,
  }
}

export function exportJson(payload: ExportPayload): string {
  return JSON.stringify(payload, null, 2)
}

function csvCell(value: string | number | undefined): string {
  const text = value === undefined ? '' : String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function exportDecisionsCsv(
  payload: ExportPayload,
): string {
  const header = [
    'decision_id',
    'paragraph_id',
    'section_id',
    'section_type',
    'section_title',
    'paragraph_title',
    'rule_id',
    'rule_label',
    'matched_text',
    'action',
    'replacement',
    'status',
    'decided_at',
    'applied_at',
    'paragraph_text',
  ]
  const paragraphMap = new Map(payload.paragraphs.map((paragraph) => [paragraph.paragraphId, paragraph]))
  const rows = payload.decisions.map((decision) => {
    const paragraph = paragraphMap.get(decision.paragraphId)
    return [
      decision.id,
      decision.paragraphId,
      paragraph?.sectionId,
      paragraph?.sectionType,
      paragraph?.sectionTitle,
      paragraph?.paragraphTitle,
      decision.ruleId,
      decision.ruleLabel,
      decision.matchedText,
      decision.action,
      decision.replacement,
      decision.status,
      new Date(decision.decidedAt).toISOString(),
      decision.appliedAt ? new Date(decision.appliedAt).toISOString() : '',
      paragraph?.text,
    ]
      .map(csvCell)
      .join(',')
  })
  return [header.join(','), ...rows].join('\n')
}

export interface ExportFile {
  name: string
  mime: string
  content: string
}

export function buildExportFiles(corpusVersion: string, payload: ExportPayload): ExportFile[] {
  return [
    {
      name: `term-decisions-${corpusVersion}.json`,
      mime: 'application/json',
      content: exportJson(payload),
    },
    {
      name: `term-decisions-${corpusVersion}.csv`,
      mime: 'text/csv',
      content: exportDecisionsCsv(payload),
    },
  ]
}
