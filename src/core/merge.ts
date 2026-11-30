import { analyzePackage, collectRefs } from './analyze';
import { hashCard, hashFileContent } from './canonical';
import type {
  AttachmentFile,
  CardGroup,
  FileGroup,
  InstructionCard,
  InstructionPackage,
  JumpResolution,
  LoadedSide,
  MergeReportEntry,
  MergedPackage,
  SameNameRow,
} from './types';

/** 读入一包:计算卡片/附件的内容哈希并做完整性诊断 */
export async function loadSide(pkg: InstructionPackage): Promise<LoadedSide> {
  const cardHash: Record<string, string> = {};
  for (const card of pkg.cards) cardHash[card.id] = await hashCard(card);
  const fileHash: Record<string, string> = {};
  for (const file of pkg.files) fileHash[file.path] = await hashFileContent(file.content);
  return { pkg, cardHash, fileHash, analysis: analyzePackage(pkg) };
}

function defaultRationale(group: Pick<CardGroup, 'identical' | 'variants'>): string {
  const sides = group.variants.map((v) => `${v.side} 组(${v.card.version ?? '未标版本'})`).join('、');
  if (group.identical) {
    return '两包该卡内容逐字相同(内容哈希一致),自动保留一份,附件与跳转共用同一套。';
  }
  if (group.variants.length === 1) {
    return `仅 ${group.variants[0].side} 组包含此卡,直接保留。`;
  }
  return `同名卡片存在两个版本:${sides}。默认保留 A 组版本;可切换 B 组或两边都留,跟随该卡的附件与跳转会相应变化。`;
}

/** 跨包按 cardId 归并卡片组 */
export function buildCardGroups(a: LoadedSide, b: LoadedSide): CardGroup[] {
  const ids = [...new Set([...a.pkg.cards.map((c) => c.id), ...b.pkg.cards.map((c) => c.id)])];
  return ids.map((id) => {
    const cardA = a.pkg.cards.find((c) => c.id === id);
    const cardB = b.pkg.cards.find((c) => c.id === id);
    const variants = [
      cardA ? { side: 'A' as const, card: cardA, hash: a.cardHash[id] } : null,
      cardB ? { side: 'B' as const, card: cardB, hash: b.cardHash[id] } : null,
    ].filter((v): v is NonNullable<typeof v> => v !== null);
    const identical = variants.length === 2 && variants[0].hash === variants[1].hash;
    const onlySide = variants.length === 1 ? variants[0].side : 'A';
    const group: CardGroup = {
      id,
      title: variants[0].card.title,
      variants,
      identical,
      selection: identical || variants.length === 1 ? onlySide : 'A',
      confirmed: false,
      rationale: '',
    };
    group.rationale = defaultRationale(group);
    return group;
  });
}

/** 跨包按内容哈希归并附件,标出“同内容不同路径”的可共用项 */
export function buildFileGroups(a: LoadedSide, b: LoadedSide): FileGroup[] {
  const byHash = new Map<string, FileGroup>();
  const collect = (side: 'A' | 'B', loaded: LoadedSide) => {
    for (const file of loaded.pkg.files) {
      const hash = loaded.fileHash[file.path];
      let group = byHash.get(hash);
      if (!group) {
        group = { hash, occurrences: [], sameContentDifferentPath: false };
        byHash.set(hash, group);
      }
      group.occurrences.push({ side, path: file.path, mime: file.mime });
    }
  };
  collect('A', a);
  collect('B', b);
  for (const group of byHash.values()) {
    group.sameContentDifferentPath = new Set(group.occurrences.map((o) => o.path)).size > 1;
  }
  return [...byHash.values()];
}

/** 按路径对照同名文件,标出“同名不同内容” */
export function buildSameNameRows(a: LoadedSide, b: LoadedSide): SameNameRow[] {
  const paths = [
    ...new Set([...a.pkg.files.map((f) => f.path), ...b.pkg.files.map((f) => f.path)]),
  ].sort();
  return paths.map((path) => {
    const fa = a.pkg.files.find((f) => f.path === path);
    const fb = b.pkg.files.find((f) => f.path === path);
    const aInfo = fa ? { hash: a.fileHash[path], mime: fa.mime } : undefined;
    const bInfo = fb ? { hash: b.fileHash[path], mime: fb.mime } : undefined;
    return {
      path,
      ...(aInfo ? { a: aInfo } : {}),
      ...(bInfo ? { b: bInfo } : {}),
      sameContent: Boolean(aInfo && bInfo && aInfo.hash === bInfo.hash),
    } satisfies SameNameRow;
  });
}

interface KeptCard {
  side: 'A' | 'B';
  originalId: string;
  outputId: string;
  card: InstructionCard;
  /** 该卡片组选择了“两边都留”时为 true,标题需要加版本后缀 */
  bothMode: boolean;
}

/**
 * 生成合并包:
 * - 附件按内容哈希去重,同内容共用一份;同名不同内容时 B 组文件改名到 B组/ 前缀
 * - 跳转按核对决定重写,并记录最终落点,保证导出再读入后仍跳到选定卡片
 */
export function buildMergedPackage(
  a: LoadedSide,
  b: LoadedSide,
  groups: CardGroup[],
): MergedPackage {
  const report: MergeReportEntry[] = [];

  // ---- 1. 附件落盘规划:mergedPath 按哈希去重,同名冲突时 B 组改名 ----
  const claimedPath = new Map<string, string>(); // mergedPath -> hash
  const hashToPath = new Map<string, string>();
  const sidePathMap: Record<'A' | 'B', Map<string, string>> = {
    A: new Map(),
    B: new Map(),
  };
  const fileContentByHash = new Map<string, AttachmentFile>();
  const collisions: { path: string; mergedPath: string }[] = [];

  const planSide = (side: 'A' | 'B', loaded: LoadedSide) => {
    for (const file of loaded.pkg.files) {
      const hash = loaded.fileHash[file.path];
      fileContentByHash.set(hash, file);
      const existing = hashToPath.get(hash);
      if (existing) {
        // 内容完全一致 → 共用同一份,即使两边路径写法不同
        sidePathMap[side].set(file.path, existing);
        continue;
      }
      let mergedPath = file.path;
      if (side === 'B' && claimedPath.has(mergedPath)) {
        mergedPath = `B组/${file.path}`;
        let n = 1;
        while (claimedPath.has(mergedPath)) {
          mergedPath = `B组/${n++}/${file.path}`;
        }
        // 先记下,等保留决定明确后,只有真被引用的冲突才报告
        collisions.push({ path: file.path, mergedPath });
      }
      claimedPath.set(mergedPath, hash);
      hashToPath.set(hash, mergedPath);
      sidePathMap[side].set(file.path, mergedPath);
    }
  };
  planSide('A', a);
  planSide('B', b);

  // ---- 2. 按决定选出保留卡片,确定输出 id ----
  const kept: KeptCard[] = [];
  const primaryOutput = new Map<string, string>(); // 原 cardId -> 主输出 id

  for (const group of groups) {
    const keep: ('A' | 'B')[] =
      group.selection === 'both'
        ? group.variants.map((v) => v.side)
        : [group.selection];
    for (const side of keep) {
      const variant = group.variants.find((v) => v.side === side);
      if (!variant) continue;
      const outputId =
        group.selection === 'both' && side === 'B' ? `${group.id}__B` : group.id;
      kept.push({
        side,
        originalId: group.id,
        outputId,
        card: variant.card,
        bothMode: group.selection === 'both',
      });
      if (!primaryOutput.has(group.id)) primaryOutput.set(group.id, outputId);
    }
    if (group.identical) {
      report.push({
        level: 'info',
        text: `卡片 ${group.id}:两包内容哈希一致,保留一份(${group.selection} 组版本),两边引用共用。`,
      });
    } else if (group.selection === 'both') {
      report.push({
        level: 'info',
        text: `卡片 ${group.id}:两个版本都保留,A 组 id=${group.id},B 组 id=${group.id}__B,各自附件与跳转按版本分开。`,
      });
    } else {
      const chosen = group.variants.find((v) => v.side === group.selection);
      report.push({
        level: 'info',
        text: `卡片 ${group.id}:保留 ${group.selection} 组版本(${chosen?.card.version ?? '未标版本'}),跟随它的附件与跳转已按该版本重写。`,
      });
    }
  }

  // ---- 3. 克隆卡片,重写附件路径与跳转 ----
  const jumpResolutions: JumpResolution[] = [];
  const mergedCards: InstructionCard[] = kept.map((entry) => {
    const clone: InstructionCard = JSON.parse(JSON.stringify(entry.card)) as InstructionCard;
    clone.id = entry.outputId;
    const map = sidePathMap[entry.side];
    const otherSide: 'A' | 'B' = entry.side === 'A' ? 'B' : 'A';
    const rewriteAttachment = (path: string | undefined): string | undefined => {
      if (!path) return path;
      const mapped = map.get(path);
      if (mapped) return mapped;
      // 本侧缺失(如同内容卡在 A 包缺图、B 包有图):借用另一侧同路径附件
      const borrowed = sidePathMap[otherSide].get(path);
      if (borrowed) {
        report.push({
          level: 'info',
          text: `卡片 ${entry.outputId} 需要的 ${path} 在 ${entry.side} 包缺失,已借用 ${otherSide} 包的同路径附件。`,
        });
        return borrowed;
      }
      report.push({
        level: 'warning',
        text: `卡片 ${entry.outputId} 保留 ${entry.side} 组版本,但其引用的附件 ${path} 两包都没有,合并包中仍是断链。`,
      });
      return path;
    };
    clone.cover = rewriteAttachment(clone.cover);
    clone.steps.forEach((step) => {
      step.image = rewriteAttachment(step.image);
    });

    const newJumps: string[] = [];
    for (const target of clone.jumps) {
      const targetGroup = groups.find((g) => g.id === target);
      let resolvedId: string | null = null;
      if (targetGroup) {
        if (targetGroup.selection === 'both') {
          // 两边都留:优先跳到同一血脉的版本,没有则落主版本
          const sameLineage = kept.find(
            (k) => k.originalId === target && k.side === entry.side,
          );
          resolvedId = sameLineage?.outputId ?? primaryOutput.get(target) ?? null;
        } else {
          resolvedId = primaryOutput.get(target) ?? null;
        }
      }
      if (resolvedId) {
        newJumps.push(resolvedId);
      } else {
        report.push({
          level: 'warning',
          text: `卡片 ${entry.outputId} 的跳转目标 ${target} 在两包中都不存在,断链保留原标记。`,
        });
        newJumps.push(target);
      }
      jumpResolutions.push({ fromCard: entry.outputId, targetId: target, resolvedId });
    }
    clone.jumps = newJumps;
    if (entry.bothMode) {
      clone.title = `${clone.title}(${entry.side} 组版)`;
    }
    return clone;
  });

  // ---- 4. 只保留被保留卡片实际引用的附件,其余报告剔除 ----
  const neededPaths = new Set<string>();
  for (const card of mergedCards) {
    for (const ref of collectRefs(card)) {
      if (ref.kind === 'attachment') neededPaths.add(ref.target);
    }
  }
  const mergedFiles: AttachmentFile[] = [];
  for (const [mergedPath, hash] of claimedPath) {
    if (neededPaths.has(mergedPath)) {
      const origin = fileContentByHash.get(hash)!;
      mergedFiles.push({ path: mergedPath, mime: origin.mime, content: origin.content });
      const collision = collisions.find((c) => c.mergedPath === mergedPath);
      if (collision) {
        report.push({
          level: 'warning',
          text: `同名文件 ${collision.path} 两边内容不同:A 组保留原路径,B 组版本改存为 ${collision.mergedPath},按各卡所属版本分别引用。`,
        });
      }
    } else {
      report.push({
        level: 'info',
        text: `附件 ${mergedPath} 没有被任何保留卡片引用,不进合并包。`,
      });
    }
  }
  mergedFiles.sort((x, y) => x.path.localeCompare(y.path));

  const cardOrigins: Record<string, string> = {};
  for (const entry of kept) {
    const group = groups.find((g) => g.id === entry.originalId)!;
    cardOrigins[entry.outputId] = group.identical
      ? 'A、B 同内容共用'
      : group.selection === 'both'
        ? `${entry.side} 组版本(两边各留一份)`
        : `${entry.side} 组保留`;
  }

  return {
    kind: 'merged-package',
    name: `${a.pkg.name} × ${b.pkg.name} 合并包`,
    createdAt: new Date().toISOString(),
    cards: mergedCards,
    files: mergedFiles,
    jumpResolutions,
    report,
    cardOrigins,
    sourceInfo: {
      a: { packageId: a.pkg.packageId, name: a.pkg.name, revision: a.pkg.revision },
      b: { packageId: b.pkg.packageId, name: b.pkg.name, revision: b.pkg.revision },
    },
  };
}
