import { useAppStore } from './lib/store';
import { PlanCard } from './components/PlanCard';
import type { Arc } from './lib/geometry';

const DEFAULT_NEW_ARC: Arc = { start: 120, span: 40 };

export default function App() {
  const { state, actions } = useAppStore();

  return (
    <div className="viz-root app-shell">
      <header className="app-header">
        <div>
          <h1>方位遮挡演示</h1>
          <p className="subtitle">
            拖动两个端点圈出观察窗口，看它们跨过 0° 线、穿过固定遮挡后，什么时候能同时露出同一段天空。
            所有角度均为样例数字。
          </p>
        </div>
        <button type="button" className="primary-btn" onClick={actions.addPlan}>
          + 新建观察方案
        </button>
      </header>

      <div className="plans-grid" data-plans={state.plans.length}>
        {state.plans.map((plan, index) => (
          <PlanCard
            key={plan.id}
            plan={plan}
            index={index}
            totalPlans={state.plans.length}
            defaultArc={DEFAULT_NEW_ARC}
            onMoveHandle={(layer, i, handle, angle) =>
              actions.moveHandle(plan.id, layer, i, handle, angle)
            }
            onShiftArc={(layer, i, delta) => actions.shiftArc(plan.id, layer, i, delta)}
            onSelect={(layer, i, handle) => actions.select(plan.id, layer, i, handle)}
            onSetArc={(layer, i, start, span) => actions.setArc(plan.id, layer, i, start, span)}
            onAddArc={(layer, arc) => actions.addArc(plan.id, layer, arc)}
            onRemoveArc={(layer, i) => actions.removeArc(plan.id, layer, i)}
            onSetSnap={(enabled) => actions.setSnap(plan.id, enabled)}
            onSetHighlight={(arc) => actions.setHighlight(plan.id, arc)}
            onApplyPreset={(presetId) => actions.applyPreset(plan.id, presetId)}
            onDuplicate={() => actions.duplicatePlan(plan.id)}
            onRemove={() => actions.removePlan(plan.id)}
            onRename={(name) => actions.renamePlan(plan.id, name)}
          />
        ))}
      </div>

      <footer className="app-footer">
        <p>
          说明：内圈红色斜线为固定遮挡，外圈蓝色为候选观察窗口，青色为扣除遮挡后露出的天空；
          点击下方可见段可在环上高亮对应范围。设置会自动保存在本浏览器，刷新后还原。
        </p>
      </footer>
    </div>
  );
}
