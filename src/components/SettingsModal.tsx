import { useStore } from '../store';
import type { Settings } from '../types';
import { Modal } from './Modal';

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const { state, dispatch } = useStore();

  const choose = (childFallback: Settings['childFallback']) =>
    dispatch({ type: 'setSettings', settings: { ...state.settings, childFallback } });

  return (
    <Modal title="回退设定" onClose={onClose}>
      <p className="muted">当儿童版讲词缺失时，导览屏按以下规则处理：</p>
      <div className="stack">
        <label className="radio-pill radio-pill--block">
          <input
            type="radio"
            name="fallback"
            checked={state.settings.childFallback === 'normal'}
            onChange={() => choose('normal')}
          />
          <span>
            <strong>回退显示普通版</strong>
            <small className="muted">儿童版为空时，实际显示普通版，并打上「已回退」标记。</small>
          </span>
        </label>
        <label className="radio-pill radio-pill--block">
          <input
            type="radio"
            name="fallback"
            checked={state.settings.childFallback === 'mark-missing'}
            onChange={() => choose('mark-missing')}
          />
          <span>
            <strong>显式标记缺失</strong>
            <small className="muted">不回退，导览屏显示「无可用讲词」，提醒补写儿童版。</small>
          </span>
        </label>
      </div>
    </Modal>
  );
}
