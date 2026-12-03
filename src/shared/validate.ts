import type { Candidate, CandidateSet } from './model';

export type IssueKind = 'duplicate-width' | 'empty-width' | 'invalid-width' | 'missing-image';

export interface CandidateIssue {
  kind: IssueKind;
  setId: string;
  setLabel: string;
  candidateKey: string;
  candidateIndex: number;
  message: string;
  /** Key of the other candidate when two widths collide. */
  otherKey?: string;
  otherIndex?: number;
}

export interface SetIssueSummary {
  setId: string;
  setLabel: string;
  issues: CandidateIssue[];
}

function candidateLabel(index: number, width: string): string {
  const trimmed = width.trim();
  return trimmed ? `第 ${index + 1} 项（宽度 ${trimmed}）` : `第 ${index + 1} 项`;
}

export function validateSets(sets: CandidateSet[]): SetIssueSummary[] {
  const summaries: SetIssueSummary[] = [];
  for (const set of sets) {
    const issues: CandidateIssue[] = [];
    const byWidth = new Map<string, Candidate[]>();

    set.candidates.forEach((candidate, index) => {
      const base = {
        setId: set.id,
        setLabel: set.label,
        candidateKey: candidate.key,
        candidateIndex: index,
      };
      const trimmed = candidate.width.trim();
      if (!trimmed) {
        issues.push({
          ...base,
          kind: 'empty-width',
          message: `${candidateLabel(index, candidate.width)}的宽度为空，需要补一个正整数宽度。`,
        });
      } else {
        const width = Number(trimmed);
        if (!Number.isFinite(width) || width <= 0) {
          issues.push({
            ...base,
            kind: 'invalid-width',
            message: `${candidateLabel(index, candidate.width)}的宽度不是有效正整数。`,
          });
        } else {
          const key = String(width);
          const list = byWidth.get(key) ?? [];
          list.push(candidate);
          byWidth.set(key, list);
        }
      }
      if (!candidate.imageId) {
        issues.push({
          ...base,
          kind: 'missing-image',
          message: `${candidateLabel(index, candidate.width)}没有关联到任何图片。`,
        });
      }
    });

    for (const [width, list] of byWidth) {
      if (list.length < 2) continue;
      for (const candidate of list) {
        const index = set.candidates.findIndex((item) => item.key === candidate.key);
        const other = list.find((item) => item.key !== candidate.key);
        issues.push({
          setId: set.id,
          setLabel: set.label,
          candidateKey: candidate.key,
          candidateIndex: index,
          kind: 'duplicate-width',
          message: `第 ${index + 1} 项与第 ${
            set.candidates.findIndex((item) => item.key === other?.key) + 1
          } 项都写了宽度 ${width}，冲突项需要改成不同宽度。`,
          otherKey: other?.key,
          otherIndex: set.candidates.findIndex((item) => item.key === other?.key),
        });
      }
    }

    if (issues.length) {
      summaries.push({ setId: set.id, setLabel: set.label, issues });
    }
  }
  return summaries;
}

export function issuesForCandidate(
  summaries: SetIssueSummary[],
  setId: string,
  candidateKey: string,
): CandidateIssue[] {
  const set = summaries.find((item) => item.setId === setId);
  return set ? set.issues.filter((issue) => issue.candidateKey === candidateKey) : [];
}

/** Compact fingerprint so the host can tell when the validated config changed. */
export function setsFingerprint(sets: CandidateSet[]): string {
  return sets
    .map((set) => `${set.id}:${set.ratio}:${set.candidates.map((c) => `${c.width}|${c.imageId}`).join(',')}`)
    .join(';');
}
