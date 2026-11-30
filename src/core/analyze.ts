import type {
  AssemblyStep,
  CardDiagnostic,
  CardRef,
  InstructionCard,
  InstructionPackage,
  PackageAnalysis,
} from './types';

/** 收集一张卡片上的全部引用(头图、步骤小图、跳转) */
export function collectRefs(card: InstructionCard): CardRef[] {
  const refs: CardRef[] = [];
  if (card.cover) {
    refs.push({ kind: 'attachment', target: card.cover, step: -1, label: '卡片头图' });
  }
  card.steps.forEach((step: AssemblyStep, index) => {
    if (step.image) {
      refs.push({
        kind: 'attachment',
        target: step.image,
        step: index,
        label: `第 ${index + 1} 步「${step.title}」小图`,
      });
    }
  });
  card.jumps.forEach((target) => {
    refs.push({ kind: 'jump', target, step: -1, label: `跳转 → ${target}` });
  });
  return refs;
}

/** 对一包做完整性诊断:哪些卡片可用,哪些缺附件 / 缺跳转目标 */
export function analyzePackage(pkg: InstructionPackage): PackageAnalysis {
  const filePaths = new Set(pkg.files.map((f) => f.path));
  const cardIds = new Set(pkg.cards.map((c) => c.id));
  const referenced = new Set<string>();
  const perCard: CardDiagnostic[] = [];
  const refs: CardRef[] = [];

  for (const card of pkg.cards) {
    const cardRefs = collectRefs(card);
    refs.push(...cardRefs);
    const missingAttachments: string[] = [];
    const missingJumps: string[] = [];
    for (const ref of cardRefs) {
      if (ref.kind === 'attachment') {
        referenced.add(ref.target);
        if (!filePaths.has(ref.target)) missingAttachments.push(ref.target);
      } else if (!cardIds.has(ref.target)) {
        missingJumps.push(ref.target);
      }
    }
    perCard.push({
      cardId: card.id,
      missingAttachments,
      missingJumps,
      usable: missingAttachments.length === 0 && missingJumps.length === 0,
    });
  }

  const unreferencedFiles = pkg.files
    .map((f) => f.path)
    .filter((path) => !referenced.has(path));

  return {
    refs,
    perCard,
    unreferencedFiles,
    usableCardIds: perCard.filter((d) => d.usable).map((d) => d.cardId),
    brokenCardIds: perCard.filter((d) => !d.usable).map((d) => d.cardId),
  };
}
