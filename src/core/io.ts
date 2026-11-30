import type { InstructionPackage, MergedPackage } from './types';

function assertObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`${label} 不是合法的 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function normalizeCard(raw: unknown): InstructionPackage['cards'][number] {
  const card = assertObject(raw, '卡片');
  return {
    id: String(card.id ?? ''),
    title: String(card.title ?? card.id ?? '未命名卡片'),
    cover: typeof card.cover === 'string' ? card.cover : undefined,
    version: typeof card.version === 'string' ? card.version : undefined,
    steps: Array.isArray(card.steps)
      ? card.steps.map((s) => {
          const step = assertObject(s, '步骤');
          return {
            title: String(step.title ?? ''),
            text: String(step.text ?? ''),
            image: typeof step.image === 'string' ? step.image : undefined,
          };
        })
      : [],
    jumps: asStringArray(card.jumps),
  };
}

function normalizeFile(raw: unknown): InstructionPackage['files'][number] {
  const file = assertObject(raw, '附件');
  return {
    path: String(file.path ?? ''),
    mime: String(file.mime ?? 'application/octet-stream'),
    content: String(file.content ?? ''),
  };
}

/** 宽松校验并规范化导入的普通讲解包 */
export function parseInstructionPackage(raw: unknown): InstructionPackage {
  const obj = assertObject(raw, '文件');
  if (obj.kind !== 'instruction-package') {
    throw new Error('文件 kind 不是 instruction-package,无法作为讲解包读入');
  }
  for (const field of ['packageId', 'name', 'group', 'revision']) {
    if (typeof obj[field] !== 'string') throw new Error(`缺少字段:${field}`);
  }
  return {
    kind: 'instruction-package',
    packageId: obj.packageId as string,
    name: obj.name as string,
    group: obj.group as string,
    revision: obj.revision as string,
    cards: Array.isArray(obj.cards) ? obj.cards.map(normalizeCard) : [],
    files: Array.isArray(obj.files) ? obj.files.map(normalizeFile) : [],
  };
}

/** 校验导入文件是否为合并包(合并包直接进预览,不再走核对) */
export function parseMergedPackage(raw: unknown): MergedPackage {
  const obj = assertObject(raw, '文件');
  if (obj.kind !== 'merged-package') throw new Error('不是合并包');
  const report = Array.isArray(obj.report)
    ? (obj.report as MergedPackage['report']).filter(
        (e) => e && (e.level === 'info' || e.level === 'warning') && typeof e.text === 'string',
      )
    : [];
  const resolutions = Array.isArray(obj.jumpResolutions)
    ? (obj.jumpResolutions as MergedPackage['jumpResolutions']).filter(
        (r) => r && typeof r.fromCard === 'string' && typeof r.targetId === 'string',
      )
    : [];
  return {
    kind: 'merged-package',
    name: typeof obj.name === 'string' ? obj.name : '读入的合并包',
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : '',
    cards: Array.isArray(obj.cards) ? obj.cards.map(normalizeCard) : [],
    files: Array.isArray(obj.files) ? obj.files.map(normalizeFile) : [],
    jumpResolutions: resolutions,
    report,
    cardOrigins:
      obj.cardOrigins && typeof obj.cardOrigins === 'object'
        ? (obj.cardOrigins as Record<string, string>)
        : {},
    sourceInfo:
      obj.sourceInfo && typeof obj.sourceInfo === 'object'
        ? (obj.sourceInfo as MergedPackage['sourceInfo'])
        : {
            a: { packageId: '', name: '', revision: '' },
            b: { packageId: '', name: '', revision: '' },
          },
  };
}

export function downloadJson(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
