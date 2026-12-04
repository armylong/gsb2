import { useWorkspace } from '../workspace';
import { ROLE_KEYS, type ConflictGroup, type MergedEntry, type SourceId } from '../lib/model';
import { Badge, Button, Card, EmptyState, Stat, cx } from './ui';

export function MergeStep() {
  const { merge, decisions, history, sources, goStep, decide, undoGroup, undoLast, resolveAll, resetDecisions } =
    useWorkspace();

  const readiness = (['A', 'B'] as SourceId[]).map((id) => {
    const s = sources[id];
    const loaded = s.rawText !== '';
    const mapped = ROLE_KEYS.every((r) => s.mapping[r] !== null);
    return { id, loaded, mapped };
  });
  const missing = readiness.filter((r) => !r.loaded || !r.mapped);

  const countBySource = (id: SourceId) => merge.entries.filter((e) => e.sourceId === id).length;
  const pendingCount = merge.conflicts.length - merge.resolvedCount;

  if (merge.entries.length === 0 && missing.length > 0) {
    return (
      <Card>
        <EmptyState
          icon={<IconMerge />}
          title="还没有可合并的行"
          desc="两份稿都需要载入并完成日期 / 样品号 / 读数三列对应；读法异常的行不会进入合并预览，但会进入未收入清单。"
          action={
            <div style={{ display: 'flex', gap: 10 }}>
              <Button onClick={() => goStep(0)}>去第 1 步载入</Button>
              <Button variant="primary" onClick={() => goStep(1)}>去第 2 步对应列</Button>
            </div>
          }
        />
      </Card>
    );
  }

  return (
    <div>
      {missing.length > 0 && (
        <div className="notice notice-warn" style={{ marginBottom: 16 }}>
          <span className="notice-icon">⚠</span>
          <div>
            还有稿未就绪：
            {missing.map((m) => (
              <Badge key={m.id} tone="amber" style={{ marginRight: 6 }}>
                稿 {m.id}：{!m.loaded ? '未载入原稿' : !m.mapped ? '列对应不完整' : ''}
              </Badge>
            ))}
            冲突预览只包含已完成对应且读法通过的行；可先
            <Button variant="ghost" size="sm" onClick={() => goStep(1)}>回到列对应</Button>
            补齐。
          </div>
        </div>
      )}

      <div className="merge-summary">
        <Stat label="稿 A 候选行" value={countBySource('A')} tone="blue" />
        <Stat label="稿 B 候选行" value={countBySource('B')} tone="purple" />
        <Stat label="冲突组（同样品+日期、读数不同）" value={merge.conflicts.length} tone="amber" />
        <Stat label="已逐组决定" value={merge.resolvedCount} tone="green" />
        <Stat label="待决定" value={pendingCount} tone={pendingCount > 0 ? 'red' : 'green'} />
        <Stat label="同键同值重复组" value={merge.duplicateConsistentGroups} tone="teal" hint="读数一致，两行都保留并带来源" />
        <Stat label="最终将收入" value={merge.accepted.length} tone="green" />
        <Stat label="将进入未收入清单" value={merge.excluded.length} tone="red" />
      </div>

      <Card
        title={`冲突裁决 · ${merge.conflicts.length} 组`}
        actions={
          <>
            <Button size="sm" onClick={() => resolveAll('A')} disabled={merge.conflicts.length === 0}>全部保留稿 A</Button>
            <Button size="sm" onClick={() => resolveAll('B')} disabled={merge.conflicts.length === 0}>全部保留稿 B</Button>
            <Button size="sm" onClick={undoLast} disabled={history.length === 0}>撤销上一步</Button>
            <Button size="sm" variant="danger" onClick={resetDecisions} disabled={Object.keys(decisions).length === 0}>全部还原</Button>
          </>
        }
      >
        {merge.conflicts.length === 0 ? (
          <div className="notice notice-ok">
            <span className="notice-icon">✓</span>
            <div>没有发现「相同样品号 + 相同日期但读数不同」的冲突组。两份表的有效行将全部追加到结果中（同键同值的重复行会各自保留来源，方便核对）。</div>
          </div>
        ) : (
          <div>
            <p className="hint-text" style={{ marginBottom: 12 }}>
              每组左右是两份稿中同一样品、同一日期的读数。点任意一侧即决定保留它；被放弃的一行会进「未收入清单」并写明原因。
              撤销某组决定后，两边行的来源与收入状态会一起还原。
            </p>
            {merge.conflicts.map((g) => (
              <ConflictCardView
                key={g.groupId}
                group={g}
                decision={decisions[g.groupId] ?? null}
                onChoose={(entryId) => decide(g.groupId, entryId)}
                onUndo={() => undoGroup(g.groupId)}
              />
            ))}
          </div>
        )}
      </Card>

      <Card
        title={`追加结果预览 · ${merge.accepted.length} 行`}
        actions={<Button variant="primary" onClick={() => goStep(4)}>去下载导出 →</Button>}
        bodyClassName="tight"
      >
        <div className="table-scroll" style={{ maxHeight: 480 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>样品号</th>
                <th>读数</th>
                <th>来源</th>
                <th>原始行</th>
                <th>回溯锚点</th>
              </tr>
            </thead>
            <tbody>
              {merge.accepted.slice(0, 300).map((e) => (
                <tr key={e.id}>
                  <td className="mono">{e.dateDisplay}</td>
                  <td className="mono"><strong>{e.sampleDisplay}</strong></td>
                  <td className="mono"><strong style={{ color: 'var(--accent-deep)' }}>{e.readingValue}</strong></td>
                  <td><Badge tone={e.sourceId === 'A' ? 'blue' : 'purple'}>{e.sourceLabel}</Badge></td>
                  <td className="mono" style={{ whiteSpace: 'nowrap' }}>L{e.startLine}{e.endLine !== e.startLine ? `–${e.endLine}` : ''}</td>
                  <td className="mono" style={{ fontSize: 12, color: 'var(--ink-3)', whiteSpace: 'nowrap' }}>
                    {e.sourceLabel}！第 {e.startLine}{e.endLine !== e.startLine ? `–${e.endLine}` : ''} 行
                  </td>
                </tr>
              ))}
              {merge.accepted.length === 0 && (
                <tr><td colSpan={6}><div className="empty-state" style={{ padding: 28 }}>当前没有将收入的行——冲突可能都还没裁决。</div></td></tr>
              )}
            </tbody>
          </table>
        </div>
        {merge.accepted.length > 300 && (
          <div style={{ padding: '10px 18px', fontSize: 12.5, color: 'var(--ink-3)', borderTop: '1px solid var(--line)' }}>
            预览仅显示前 300 行，下载的有效行 CSV 包含全部 {merge.accepted.length} 行。
          </div>
        )}
      </Card>
    </div>
  );
}

function ConflictCardView({
  group,
  decision,
  onChoose,
  onUndo,
}: {
  group: ConflictGroup;
  decision: string | null;
  onChoose: (entryId: string) => void;
  onUndo: () => void;
}) {
  const resolved = decision !== null && group.entries.some((e) => e.id === decision);
  const winner = resolved ? group.entries.find((e) => e.id === decision) : null;
  return (
    <div className={cx('conflict-card', resolved && 'resolved')}>
      <div className="conflict-head">
        <span className="conflict-key">
          <span className="key-date">{group.dateDisplay}</span>
          样品 {group.sampleDisplay}
        </span>
        {resolved ? <Badge tone="green">已保留 {winner?.sourceLabel}</Badge> : <Badge tone="amber">待决定 · 读数不一致</Badge>}
        <span className="spacer">
          {resolved && <Button size="sm" onClick={onUndo}>↩ 撤销本组选择</Button>}
        </span>
      </div>
      <div className="conflict-entries">
        {group.entries.map((e) => (
          <EntryCardView key={e.id} entry={e} selected={decision === e.id} onChoose={() => onChoose(e.id)} />
        ))}
      </div>
    </div>
  );
}

function EntryCardView({ entry, selected, onChoose }: { entry: MergedEntry; selected: boolean; onChoose: () => void }) {
  return (
    <button type="button" className={cx('entry-card', selected && 'selected')} onClick={onChoose} aria-pressed={selected}>
      <span className="entry-top">
        <Badge tone={entry.sourceId === 'A' ? 'blue' : 'purple'}>{entry.sourceLabel}</Badge>
        <span className="hint-text" style={{ marginLeft: 'auto' }}>{entry.fileName ?? '粘贴内容'}</span>
      </span>
      <span className="entry-reading differs">
        {entry.readingRaw}
        <span style={{ fontSize: 13, color: 'var(--ink-3)', fontWeight: 600, marginLeft: 8 }}>= {entry.readingValue}</span>
      </span>
      <span className="entry-meta">
        <span>日期 {entry.dateDisplay} · 样品 {entry.sampleDisplay}</span>
        <span>原稿位置：第 {entry.startLine}{entry.endLine !== entry.startLine ? `–${entry.endLine}` : ''} 物理行（记录 #{entry.recordIndex + 1}）</span>
      </span>
      <span className="entry-excerpt" title={entry.rawRecord}>{entry.rawRecord}</span>
      <span className="choice-hint">{selected ? '✓ 这一侧将进入有效行' : `点击保留${entry.sourceLabel}这一侧`}</span>
    </button>
  );
}

function IconMerge() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M4 7h6v10H4zM14 7h6v10h-6z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M10 12h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
