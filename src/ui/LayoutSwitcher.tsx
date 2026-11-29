import { LAYOUTS } from '../engine/layouts.js';
import type { LabController } from '../hooks/useLab.js';

interface Props {
  lab: LabController;
  /** 需要用户决定未落地重音去留时，目标布局 id 暂存于此 */
  pendingTarget: string | null;
  onPendingTargetChange: (id: string | null) => void;
}

export function LayoutSwitcher({ lab, pendingTarget, onPendingTargetChange }: Props) {
  const { state, switchLayout } = lab;

  const requestSwitch = (layoutId: string) => {
    if (layoutId === state.layoutId) return;
    if (state.pending) {
      onPendingTargetChange(layoutId); // 弹窗让用户选择
    } else {
      switchLayout(layoutId, null);
    }
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>键盘布局</h2>
      </div>
      <div className="layout-tabs">
        {LAYOUTS.map((layout) => (
          <button
            type="button"
            key={layout.id}
            className={`layout-tab ${state.layoutId === layout.id ? 'layout-tab-on' : ''}`}
            onClick={() => requestSwitch(layout.id)}
          >
            {layout.name}
          </button>
        ))}
      </div>
      <p className="layout-desc">{LAYOUTS.find((l) => l.id === state.layoutId)?.description}</p>

      {pendingTarget && state.pending && (
        <div className="modal-mask" role="dialog" aria-modal="true">
          <div className="modal">
            <h3>还有没落地的重音「{state.pending.symbol}」</h3>
            <p>
              切换到另一套布局前，必须先处理它，避免被新布局误用。请选择：
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  switchLayout(pendingTarget, 'standalone');
                  onPendingTargetChange(null);
                }}
              >
                留下单独符号「{state.pending.symbol}」再切
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={() => {
                  switchLayout(pendingTarget, 'discard');
                  onPendingTargetChange(null);
                }}
              >
                直接丢弃再切
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => onPendingTargetChange(null)}
              >
                取消，先打完组合
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
