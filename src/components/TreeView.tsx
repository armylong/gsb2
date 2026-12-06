import { useMemo } from 'react';
import { fDescribe, fEq, fToString, ONE } from '../fraction';
import {
  COLOR_LABEL,
  TreeNode,
  boxTotal,
  collectLeaves,
  pathTo,
  totalLeafProb,
} from '../rule';
import { Beads, ColorChip } from './Beads';

interface Props {
  tree: TreeNode[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

function NodeView({
  node,
  selectedIds,
  onSelect,
}: {
  node: TreeNode;
  selectedIds: Set<string>;
  onSelect: (id: string) => void;
}) {
  const selected = selectedIds.has(node.id);
  return (
    <li className={selected ? 'tree-node selected' : 'tree-node'}>
      <button className="node-chip" onClick={() => onSelect(node.id)}>
        <span className="node-box">盒{node.box}</span>
        {node.empty ? (
          <span className="node-empty">空盒 · 抽不下去</span>
        ) : (
          <>
            <ColorChip color={node.color!} />
            <span className="node-prob">{fToString(node.prob)}</span>
          </>
        )}
        <span className="node-cum">累计 {fToString(node.cumProb)}</span>
      </button>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((c) => (
            <NodeView key={c.id} node={c} selectedIds={selectedIds} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function TreeView({ tree, selectedId, onSelect }: Props) {
  const total = useMemo(() => totalLeafProb(tree), [tree]);
  const leafCount = useMemo(() => collectLeaves(tree).length, [tree]);
  const selectedIds = useMemo(() => {
    if (!selectedId) return new Set<string>();
    const path = pathTo(tree, selectedId);
    return new Set((path ?? []).map((n) => n.id));
  }, [tree, selectedId]);

  return (
    <section className="panel">
      <h2>2 · 所有可能的分支（同色珠子合为一支）</h2>
      <p className="hint">点任意一支，可以在下面看到这条路的细节。</p>
      <ul className="tree-root">
        {tree.map((n) => (
          <NodeView key={n.id} node={n} selectedIds={selectedIds} onSelect={onSelect} />
        ))}
      </ul>
      <p className={fEq(total, ONE) ? 'total-ok' : 'total-bad'}>
        全部 {leafCount} 种结局的机会合计 = {fDescribe(total)}
        {fEq(total, ONE) ? ' ✓ 核对无误' : ' ✗ 不等于 1，规则有问题'}
      </p>
      {selectedId && <PathDetail tree={tree} selectedId={selectedId} />}
    </section>
  );
}

function PathDetail({ tree, selectedId }: { tree: TreeNode[]; selectedId: string }) {
  const path = pathTo(tree, selectedId);
  if (!path) return null;
  const last = path[path.length - 1];
  const productExpr = path.map((n) => fToString(n.prob)).join(' × ');

  return (
    <div className="path-detail">
      <h3>选中的这条路</h3>
      <ol>
        {path.map((n) => (
          <li key={n.id}>
            第 {n.step} 步 · 盒{n.box} · 抽前盒里剩 {boxTotal(n.before)} 颗
            <Beads box={n.before} />
            {n.empty ? (
              <strong>盒子是空的，这条路到此结束</strong>
            ) : (
              <>
                → 抽到{COLOR_LABEL[n.color!]}，这一步的分数是{' '}
                <strong>{fToString(n.prob)}</strong>
              </>
            )}
          </li>
        ))}
      </ol>
      <p>
        整条路的机会 = {productExpr} = <strong>{fDescribe(last.cumProb)}</strong>
      </p>
    </div>
  );
}
