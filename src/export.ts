import {
  Instrument,
  keyName,
  spellingName,
  spell,
  writtenFifths,
  isOutOfRange,
} from './music';
import { FlatMeasure, PieceData, tieChains } from './pieces';

/**
 * 生成"抄出选段"的文本:含继承调号、逐小节音名(记谱+实际)、
 * 跨选区连音提示与越界提示。
 */
export function buildExcerpt(
  piece: PieceData,
  flat: FlatMeasure[],
  start: number,
  end: number,
  inst: Instrument,
  altKey: Record<number, boolean>,
): string {
  const lines: string[] = [];
  const first = flat[start];
  const concertKey = first.keyFifths;
  let partKey = writtenFifths(concertKey, inst);
  if (altKey[first.sectionIndex]) {
    partKey = partKey > 0 ? partKey - 12 : partKey + 12;
  }

  lines.push(`《${piece.title}》 选段:第 ${start + 1}–${end + 1} 小节`);
  lines.push(`乐器:${inst.name}(可用音域 ${inst.rangeLabel})`);
  lines.push(
    `调号(自第 ${first.globalIndex + 1} 小节所属段继承):原谱 ${keyName(concertKey)} / 分谱 ${keyName(partKey)}`,
  );
  lines.push('');

  const chains = tieChains(piece);
  const selectedIds = new Set<string>();
  for (let i = start; i <= end; i++)
    for (const nt of flat[i].measure.notes) selectedIds.add(nt.id);

  const tieWarnings: string[] = [];
  const rangeWarnings: string[] = [];

  for (let i = start; i <= end; i++) {
    const fm = flat[i];
    const tokens = fm.measure.notes.map((nt) => {
      const writtenMidi = nt.midi + inst.transpose;
      const wName = spellingName(spell(writtenMidi, partKey));
      const sName = spellingName(spell(nt.midi, concertKey));
      let tok = `${wName}(${sName})`;
      if (nt.tieToNext) tok += '~';
      if (isOutOfRange(writtenMidi, inst)) {
        tok += '⚠越界';
        rangeWarnings.push(`第 ${i + 1} 小节 ${wName}:超出 ${inst.name} 可用音域`);
      }
      // 跨选区连音
      const chain = chains.get(nt.id);
      if (chain) {
        const outside = chain.filter((id) => !selectedIds.has(id));
        if (outside.length > 0) {
          const pos = chain.indexOf(nt.id) === 0 ? '向后延伸到选区外' : '与选区外的前音相连';
          tieWarnings.push(`第 ${i + 1} 小节 ${wName}:连音${pos}(链上共 ${chain.length} 音)`);
        }
      }
      return tok;
    });
    lines.push(`第 ${i + 1} 小节: ${tokens.join('  ')}`);
  }

  if (tieWarnings.length > 0) {
    lines.push('');
    lines.push('连音提示(跨选区):');
    for (const w of tieWarnings) lines.push('  - ' + w);
  }
  if (rangeWarnings.length > 0) {
    lines.push('');
    lines.push('越界提示:');
    for (const w of rangeWarnings) lines.push('  - ' + w);
  }
  return lines.join('\n');
}
