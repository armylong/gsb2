import { useEffect, useMemo } from 'react';
import { EditPanel } from './components/EditPanel';
import { ShoePlan } from './components/ShoePlan';
import { StepList } from './components/StepList';
import { Toolbar } from './components/Toolbar';
import {
  type Column,
  type Crossing,
  type Foot,
  type HoleId,
  type Lacing,
  findCrossings,
  otherCol,
  straightPreset,
} from './model/lacing';
import { loadDraft, saveDraft } from './model/storage';
import { useLacingApp } from './model/useLacingApp';
import type { PendingEdit } from './model/lacing';

export default function App() {
  const start = useMemo<Lacing>(() => loadDraft() ?? straightPreset(), []);
  const { state, dispatch, impact, canCommit } = useLacingApp(start, loadDraft() ? '自动草稿' : '直排式示例');

  // 自动保存草稿, 刷新后可接着改
  useEffect(() => {
    saveDraft(state.lacing);
  }, [state.lacing]);

  const crossingsNow = useMemo(() => findCrossings(state.lacing), [state.lacing]);

  const startInsertAt = (index: number, target?: HoleId) => {
    const at = Math.max(0, Math.min(index, state.lacing.passes.length));
    const endId: Column = 'A';
    const from =
      state.lacing.passes.filter((p, i) => i < at && p.endId === endId).at(-1)?.to ??
      state.lacing.anchors.find((a) => a.endId === endId)!.hole;
    const to: HoleId =
      target ?? { col: otherCol(from.col), row: Math.min(state.lacing.rows - 1, from.row + 1) };
    const edit: PendingEdit = {
      kind: 'insert',
      index: at,
      draft: { endId, from, to, dir: 'up' },
    };
    dispatch({ type: 'startEdit', edit });
  };

  const handleCrossingClick = (c: Crossing, removed: boolean) => {
    if (removed) {
      dispatch({ type: 'acknowledge', key: c.key });
      return;
    }
    if (state.pending) return; // 预览中的新增交叉先不允许调换, 应用后再调
    dispatch({ type: 'setCrossingOver', key: c.key, over: otherCol(c.over) });
  };

  const handleHoleClick = (hole: HoleId) => {
    if (!state.pending) {
      startInsertAt(state.cursor, hole);
    }
  };

  const renderPlan = (foot: Foot) => (
    <section className={`plan-pane foot-${foot}`}>
      <h2>{foot === 'R' ? '右脚视角' : '左脚视角（镜像）'}</h2>
      <p className="mirror-note">
        {foot === 'R'
          ? 'A 列在左、B 列在右；三角形指向 = 该孔线端的进出方向。'
          : '镜像后 A、B 两列屏幕位置对调，线端叫法与上下压线关系保持一致。'}
      </p>
      <ShoePlan
        lacing={state.lacing}
        foot={foot}
        lifted={state.lifted}
        selectedStep={state.selectedStep}
        pending={state.pending}
        impact={impact}
        acknowledged={state.acknowledged}
        cursor={state.cursor}
        onSelectStep={(i) => dispatch({ type: 'selectStep', index: i })}
        onToggleLift={(endId) => dispatch({ type: 'toggleLift', endId })}
        onCrossingClick={handleCrossingClick}
        onHoleClick={handleHoleClick}
      />
    </section>
  );

  return (
    <div className="app">
      <Toolbar
        lacing={state.lacing}
        sourceName={state.sourceName}
        cursor={state.cursor}
        onLoadPreset={(lacing, name) => {
          dispatch({ type: 'load', lacing, sourceName: name });
        }}
        onCursor={(c) => dispatch({ type: 'setCursor', cursor: c })}
      />

      {state.pending && (
        <div className="preview-banner">
          正在预览改动效果（左右两脚同步显示）：红色 × 为无法保留待确认的交叉，绿色 + 为新增交叉，未涉及的交叉继续保留。
        </div>
      )}

      <main className="plans-grid">{renderPlan('R')}{renderPlan('L')}</main>

      <section className="bottom-grid">
        <div className="steps-pane">
          <h2>分步骤说明（与平面图同一份穿法）</h2>
          <p className="pane-note">
            点任一步骤，左右两脚的图会同步定位；回退查看时后续步骤保留，只是半透明暂不显示。
          </p>
          <StepList
            lacing={state.lacing}
            cursor={state.cursor}
            selectedStep={state.selectedStep}
            pending={state.pending}
            impact={impact}
            onSelect={(i) => dispatch({ type: 'selectStep', index: i })}
            onInsertAt={(i) => startInsertAt(i)}
            onRemoveAt={(i) => dispatch({ type: 'startEdit', edit: { kind: 'remove', index: i } })}
            onFlipAt={(i) => dispatch({ type: 'startEdit', edit: { kind: 'flip', index: i } })}
          />
        </div>

        <EditPanel
          lacing={state.lacing}
          pending={state.pending}
          impact={impact}
          acknowledged={state.acknowledged}
          canCommit={canCommit}
          onStartEdit={(edit) => dispatch({ type: 'startEdit', edit })}
          onAck={(key) => dispatch({ type: 'acknowledge', key })}
          onCancel={() => dispatch({ type: 'cancelEdit' })}
          onCommit={() => impact && dispatch({ type: 'commit', impact })}
        />
      </section>

      <footer className="legend">
        <span><i className="swatch end-A" />A 端走线</span>
        <span><i className="swatch end-B" />B 端走线</span>
        <span><i className="swatch dashed" />鞋舌下走线</span>
        <span>▲ 从孔下向上穿出　▼ 从孔上向下穿入</span>
        <span>交叉圆点可点击调换压线；共识别 {crossingsNow.length} 处交叉</span>
        {state.lifted && <span className="lift-note">已提起 {state.lifted} 端：点击其标签放下</span>}
      </footer>
    </div>
  );
}
