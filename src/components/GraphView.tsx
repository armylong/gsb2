import { useMemo } from 'react';
import { manuTag, records } from '../data';
import { Edge, Groups, groupAliases, groupHasUnnamed, groupLabel, groupManuBadge } from '../model';

const W = 150;
const H = 58;
const GX = 46;
const GY = 92;

interface Props {
  groups: Groups;
  edges: Edge[];
  selectedClaimId: string | null;
  onSelectClaim: (id: string) => void;
}

interface Pos {
  x: number;
  y: number;
}

export function GraphView({ groups, edges, selectedClaimId, onSelectClaim }: Props) {
  const layout = useMemo(() => {
    const ids = [...groups.members.keys()];
    const depth = new Map<string, number>(ids.map((id) => [id, 0]));
    const parentEdges = edges.filter((e) => e.claim.type === 'parent');
    // 亲子边决定辈分层次（合并前已校验无环）
    for (let i = 0; i < ids.length; i++) {
      let changed = false;
      for (const e of parentEdges) {
        const d = (depth.get(e.from) ?? 0) + 1;
        if (d > (depth.get(e.to) ?? 0)) {
          depth.set(e.to, d);
          changed = true;
        }
      }
      if (!changed) break;
    }
    // 伴侣尽量排在同一层
    const partnerEdges = edges.filter((e) => e.claim.type === 'partner');
    for (let i = 0; i < 4; i++) {
      for (const e of partnerEdges) {
        const d = Math.max(depth.get(e.from)!, depth.get(e.to)!);
        depth.set(e.from, d);
        depth.set(e.to, d);
      }
    }
    const rows = new Map<number, string[]>();
    ids.forEach((id) => {
      const d = depth.get(id)!;
      if (!rows.has(d)) rows.set(d, []);
      rows.get(d)!.push(id);
    });
    const pos = new Map<string, Pos>();
    [...rows.entries()].forEach(([d, row]) => {
      row.sort();
      row.forEach((id, i) => pos.set(id, { x: 30 + i * (W + GX), y: 24 + d * (H + GY) }));
    });
    const maxD = Math.max(0, ...rows.keys());
    const maxRow = Math.max(1, ...[...rows.values()].map((r) => r.length));
    return { pos, width: 60 + maxRow * (W + GX), height: 60 + (maxD + 1) * (H + GY) };
  }, [groups, edges]);

  // 同一对节点之间有多条连线时，横向错开
  const edgeOffsets = useMemo(() => {
    const buckets = new Map<string, number>();
    const total = new Map<string, number>();
    edges.forEach((e) => {
      const key = [e.from, e.to].sort().join('|') + '|' + e.claim.type;
      total.set(key, (total.get(key) ?? 0) + 1);
    });
    const out = new Map<string, number>();
    edges.forEach((e) => {
      const key = [e.from, e.to].sort().join('|') + '|' + e.claim.type;
      const idx = buckets.get(key) ?? 0;
      buckets.set(key, idx + 1);
      const n = total.get(key)!;
      out.set(e.claim.id, (idx - (n - 1) / 2) * 18);
    });
    return out;
  }, [edges]);

  return (
    <div className="graph-wrap">
      <svg width={layout.width} height={layout.height} role="img" aria-label="关系图">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#2563eb" />
          </marker>
          <marker id="arrow-gray" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#9ca3af" />
          </marker>
        </defs>
        {edges.map((e) => {
          const p1 = layout.pos.get(e.from)!;
          const p2 = layout.pos.get(e.to)!;
          const isParent = e.claim.type === 'parent';
          const x1 = p1.x + W / 2;
          const y1 = isParent ? p1.y + H : p1.y + H / 2;
          const x2 = p2.x + W / 2;
          const y2 = isParent ? p2.y : p2.y + H / 2;
          const mx = (x1 + x2) / 2;
          const my = (y1 + y2) / 2;
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len = Math.hypot(dx, dy) || 1;
          const off = edgeOffsets.get(e.claim.id) ?? 0;
          const cx = mx - (dy / len) * off;
          const cy = my + (dx / len) * off;
          const lx = (x1 + 2 * cx + x2) / 4;
          const ly = (y1 + 2 * cy + y2) / 4;
          const selected = e.claim.id === selectedClaimId;
          const cls = [
            'edge',
            isParent ? 'edge-parent' : 'edge-partner',
            e.status === 'undecided' ? 'edge-undecided' : '',
            selected ? 'edge-selected' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
          return (
            <g key={e.claim.id}>
              <path
                d={d}
                className={cls}
                markerEnd={isParent ? (e.status === 'undecided' ? 'url(#arrow-gray)' : 'url(#arrow)') : undefined}
              />
              <path d={d} className="edge-hit" onClick={() => onSelectClaim(e.claim.id)}>
                <title>点击查看出处句子</title>
              </path>
              <g className="edge-label" transform={`translate(${lx},${ly})`} onClick={() => onSelectClaim(e.claim.id)}>
                <rect x={-34} y={-10} width={68} height={18} rx={9} className={selected ? 'edge-label-bg selected' : 'edge-label-bg'} />
                <text textAnchor="middle" dominantBaseline="central" className="edge-label-text">
                  {manuTag(e.claim.manuscriptId)}·{isParent ? '亲子' : '伴侣'}
                </text>
              </g>
            </g>
          );
        })}
        {[...groups.members.entries()].map(([id, memberIds]) => {
          const p = layout.pos.get(id)!;
          const label = groupLabel(records, memberIds);
          const aliases = groupAliases(records, memberIds);
          const aliasText = aliases.length ? `也叫 ${aliases.join('、')}` : '';
          const unnamed = groupHasUnnamed(records, memberIds);
          const merged = memberIds.length > 1;
          const cls = ['node', unnamed ? 'node-unnamed' : '', merged ? 'node-merged' : ''].filter(Boolean).join(' ');
          return (
            <g key={id} transform={`translate(${p.x},${p.y})`} className={cls}>
              <rect width={W} height={H} rx={10} />
              <text x={W / 2} y={aliases.length ? 24 : 32} textAnchor="middle" className="node-name">
                {label}
                {unnamed ? '（未具名）' : ''}
              </text>
              {aliases.length > 0 && (
                <text x={W / 2} y={44} textAnchor="middle" className="node-alias">
                  {aliasText.length > 22 ? aliasText.slice(0, 22) + '…' : aliasText}
                </text>
              )}
              <text x={W - 8} y={15} textAnchor="end" className="node-manu">
                {groupManuBadge(records, memberIds)}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="legend">
        <span className="legend-item"><i className="swatch sw-parent" />亲子（长辈 → 晚辈）</span>
        <span className="legend-item"><i className="swatch sw-partner" />伴侣</span>
        <span className="legend-item"><i className="swatch sw-undecided" />暂不定的分歧说法</span>
        <span className="legend-item"><i className="swatch sw-merged" />已认作同一人</span>
        <span className="legend-item">点击连线可找回出处句子</span>
      </div>
    </div>
  );
}
