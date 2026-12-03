/** Shared data model for the host page and the preview iframe. */

export type ImageGroup = 'same' | 'land' | 'port' | 'default';

export interface ImageAsset {
  id: string;
  file: string;
  width: number;
  height: number;
  group: ImageGroup;
  label: string;
}

export const IMAGE_LIBRARY: ImageAsset[] = [
  { id: 'A1', file: 'sr-480.png', width: 480, height: 300, group: 'same', label: '同画幅 480 档' },
  { id: 'A2', file: 'sr-720.png', width: 720, height: 450, group: 'same', label: '同画幅 720 档' },
  { id: 'A3', file: 'sr-1080.png', width: 1080, height: 675, group: 'same', label: '同画幅 1080 档' },
  { id: 'A4', file: 'sr-1440.png', width: 1440, height: 900, group: 'same', label: '同画幅 1440 档' },
  { id: 'A5', file: 'sr-2160.png', width: 2160, height: 1350, group: 'same', label: '同画幅 2160 档' },
  { id: 'L0', file: 'ls-800.png', width: 800, height: 450, group: 'land', label: '横图 800 档' },
  { id: 'L1', file: 'ls-1600.png', width: 1600, height: 900, group: 'land', label: '横图 1600 档' },
  { id: 'L2', file: 'ls-2400.png', width: 2400, height: 1350, group: 'land', label: '横图 2400 档' },
  { id: 'P0', file: 'pt-600.png', width: 600, height: 900, group: 'port', label: '竖裁 600 档' },
  { id: 'P1', file: 'pt-900.png', width: 900, height: 1350, group: 'port', label: '竖裁 900 档' },
  { id: 'P2', file: 'pt-1350.png', width: 1350, height: 2025, group: 'port', label: '竖裁 1350 档' },
  { id: 'D1', file: 'default-640.png', width: 640, height: 400, group: 'default', label: '默认图 640 档' },
];

export const DEFAULT_IMAGE_ID = 'D1';

export function imageById(id: string | null | undefined): ImageAsset | undefined {
  return IMAGE_LIBRARY.find((img) => img.id === id);
}

export function imageUrl(asset: ImageAsset, cacheBust?: number): string {
  return cacheBust ? `/images/${asset.file}?round=${cacheBust}` : `/images/${asset.file}`;
}

export interface Candidate {
  key: string;
  /** Kept as a string so an empty draft value is representable. */
  width: string;
  imageId: string | null;
}

export interface CandidateSet {
  id: string;
  label: string;
  aspect: string;
  ratio: string;
  candidates: Candidate[];
}

let candidateKeySeed = 0;
export function nextCandidateKey(): string {
  candidateKeySeed += 1;
  return `c${candidateKeySeed}`;
}

function cand(key: string, width: number, imageId: string): Candidate {
  return { key, width: String(width), imageId };
}

export const DEFAULT_SETS: CandidateSet[] = [
  {
    id: 'same',
    label: '同画幅组（16:10）',
    aspect: '16 : 10',
    ratio: '1.6',
    candidates: [
      cand('same-1', 480, 'A1'),
      cand('same-2', 720, 'A2'),
      cand('same-3', 1080, 'A3'),
      cand('same-4', 1440, 'A4'),
      cand('same-5', 2160, 'A5'),
    ],
  },
  {
    id: 'land',
    label: '桌面横图组（16:9）',
    aspect: '16 : 9',
    ratio: '1.7778',
    candidates: [cand('land-1', 800, 'L0'), cand('land-2', 1600, 'L1'), cand('land-3', 2400, 'L2')],
  },
  {
    id: 'port',
    label: '窄屏竖裁组（2:3）',
    aspect: '2 : 3',
    ratio: '0.6667',
    candidates: [cand('port-1', 600, 'P0'), cand('port-2', 900, 'P1'), cand('port-3', 1350, 'P2')],
  },
];

export type RuleMode = 'min' | 'max' | 'range';

export interface Rule {
  id: string;
  label: string;
  enabled: boolean;
  mode: RuleMode;
  min: number;
  max: number;
  setId: string;
}

export const DEFAULT_RULES: Rule[] = [
  {
    id: 'rule-port',
    label: '竖裁：≤ 860',
    enabled: true,
    mode: 'max',
    min: 320,
    max: 860,
    setId: 'port',
  },
  {
    id: 'rule-land',
    label: '横图：720–1100',
    enabled: true,
    mode: 'range',
    min: 720,
    max: 1100,
    setId: 'land',
  },
];

/** Total horizontal padding of the preview stage (18px each side). */
export const PREVIEW_STAGE_PADDING = 36;

/** Width (CSS px) the image can occupy inside a viewport of `innerWidth`. */
export function slotWidthFor(innerWidth: number, columnPct: number): number {
  return Math.max(0, (innerWidth - PREVIEW_STAGE_PADDING) * (columnPct / 100));
}

/** sizes attribute matching that slot box: pct% of (viewport - stage padding). */
export function sizesFor(columnPct: number): string {
  const px = Math.round(((columnPct / 100) * PREVIEW_STAGE_PADDING) * 100) / 100;
  return `calc(${columnPct}vw - ${px}px)`;
}

export function ruleMedia(rule: Rule): string {
  if (rule.mode === 'min') return `(min-width: ${rule.min}px)`;
  if (rule.mode === 'max') return `(max-width: ${rule.max}px)`;
  return `(min-width: ${rule.min}px) and (max-width: ${rule.max}px)`;
}

export function ruleMatches(rule: Rule, width: number): boolean {
  if (rule.mode === 'min') return width >= rule.min;
  if (rule.mode === 'max') return width <= rule.max;
  return width >= rule.min && width <= rule.max;
}

export function setById(sets: CandidateSet[], id: string): CandidateSet | undefined {
  return sets.find((set) => set.id === id);
}

export function groupMeta(group: ImageGroup): { name: string; color: string } {
  switch (group) {
    case 'same':
      return { name: '同画幅', color: 'cyan' };
    case 'land':
      return { name: '桌面横图', color: 'green' };
    case 'port':
      return { name: '窄屏竖裁', color: 'orange' };
    default:
      return { name: '默认图', color: 'violet' };
  }
}

/** Smallest candidate whose width covers `requiredCssPx`, else the largest. */
export function estimatePick(
  candidates: Candidate[],
  requiredCssPx: number,
): { candidate: Candidate; asset: ImageAsset } | null {
  let best: { candidate: Candidate; asset: ImageAsset } | null = null;
  for (const candidate of candidates) {
    const width = Number(candidate.width);
    const asset = imageById(candidate.imageId);
    if (!Number.isFinite(width) || width <= 0 || !asset) continue;
    if (width >= requiredCssPx) {
      if (!best || width < Number(best.candidate.width)) best = { candidate, asset };
    }
  }
  if (best) return best;
  for (const candidate of candidates) {
    const width = Number(candidate.width);
    const asset = imageById(candidate.imageId);
    if (!Number.isFinite(width) || width <= 0 || !asset) continue;
    if (!best || width > Number(best.candidate.width)) best = { candidate, asset };
  }
  return best;
}
