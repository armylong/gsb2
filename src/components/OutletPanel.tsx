import type { BoardAnalysis, BoardDef, BlockReason, NodePath } from '../types';

interface Props {
  board: BoardDef;
  analysis: BoardAnalysis;
  selectedOutlet: string | null;
  onSelectOutlet: (id: string | null) => void;
  onHoverNode: (id: string | null) => void;
  onShowPath: (path: NodePath) => void;
  activePathNodeIds: Set<string>;
}

const blockStyle: Record<BlockReason['kind'], { badge: string; text: string }> = {
  'closed-valve': { badge: 'badge-red', text: '关闭的阀' },
  'reversed-check': { badge: 'badge-orange', text: '反向单向阀' },
  'no-wiring': { badge: 'badge-gray', text: '根本没接线' },
  'constraint-conflict': { badge: 'badge-purple', text: '条件互相冲突' },
};

const pathLabel = (board: BoardDef, path: NodePath) =>
  path.map((id) => board.nodes.find((n) => n.id === id)?.label ?? id).join(' → ');

export function OutletPanel({
  board,
  analysis,
  selectedOutlet,
  onSelectOutlet,
  onHoverNode,
  onShowPath,
  activePathNodeIds,
}: Props) {
  const outlets = board.nodes.filter((n) => n.kind === 'outlet');
  const label = (id: string) => board.nodes.find((n) => n.id === id)?.label ?? id;
  const current = selectedOutlet ? analysis.outlets[selectedOutlet] : null;

  return (
    <section className="panel">
      <h2>出口倒查（从出口往水源找）</h2>
      <p className="hint">点出口可在图上选中；选中后列出全部走通的路径与走不通的原因，点原因可定位到接板。</p>

      <div className="outlet-chips">
        {outlets.map((o) => {
          const a = analysis.outlets[o.id];
          const wet = a.reachableSources.length > 0;
          return (
            <button
              key={o.id}
              className={`chip ${wet ? 'chip-wet' : 'chip-dry'} ${
                selectedOutlet === o.id ? 'chip-active' : ''
              }`}
              onClick={() => onSelectOutlet(o.id)}
            >
              <span>{o.label}</span>
              <strong>{wet ? a.reachableSources.map(label).join('、') : '无水'}</strong>
            </button>
          );
        })}
      </div>

      {current && (
        <div className="detail-box">
          <h3>{label(current.outletId)} 的检查结果</h3>

          {current.reachableSources.length > 0 ? (
            <>
              <p className="ok-line">
                实际通到：<strong>{current.reachableSources.map(label).join('、')}</strong>
              </p>
              <p className="hint">
                共 {current.paths.reduce((s, p) => s + p.paths.length, 0)} 条走通的管路（已自动去环路，绕圈不算新水源），点一条在图上高亮：
              </p>
              <ul className="path-list">
                {current.paths.flatMap((p) =>
                  p.paths.map((path, i) => (
                    <li
                      key={`${p.sourceId}-${i}`}
                      className={
                        path.every((id) => activePathNodeIds.has(id)) && activePathNodeIds.size === path.length
                          ? 'path-item active'
                          : 'path-item'
                      }
                      onClick={() => onShowPath(path)}
                    >
                      <span className="path-source" style={{ background: board.nodes.find((n) => n.id === p.sourceId)?.sourceColor }} />
                      {pathLabel(board, path)}
                    </li>
                  )),
                )}
              </ul>
            </>
          ) : (
            <>
              <p className="bad-line">这个出口目前接不到任何水源，原因如下：</p>
              <ul className="block-list">
                {current.blocks.map((b) => (
                  <li key={`${b.kind}-${b.nodeId}`}>
                    <button
                      className={`block-btn ${blockStyle[b.kind].badge}`}
                      onMouseEnter={() => onHoverNode(b.nodeId)}
                      onMouseLeave={() => onHoverNode(null)}
                      onClick={() => onHoverNode(b.nodeId)}
                    >
                      <span className="block-badge">{blockStyle[b.kind].text}</span>
                      <span className="block-detail">{b.detail}</span>
                      <span className="block-locate">点击定位 →</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
