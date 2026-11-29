import { useStore } from '../store';
import { diffChars } from '../lib/diff';
import { formatTime } from '../lib/format';
import { Badge } from './Badge';
import { DiffView } from './DiffView';
import { Modal } from './Modal';

export function HistoryModal({ onClose }: { onClose: () => void }) {
  const { state, dispatch } = useStore();

  const stopName = (id: string) => {
    const s = state.stops.find((x) => x.id === id);
    return s ? `${s.code} ${s.title}` : id;
  };
  const routeName = (id: string | null) =>
    id ? state.routes.find((r) => r.id === id)?.name ?? id : '公共讲词';

  return (
    <Modal title="修改记录" onClose={onClose} wide>
      <div className="form-actions">
        <button
          className="btn btn--ghost btn--small"
          disabled={state.history.length === 0}
          onClick={() => dispatch({ type: 'clearHistory' })}
        >
          清空记录
        </button>
        <span className="muted">最多保留最近 200 条；恢复公共内容后，线路独有版本的原文仍可在此追溯。</span>
      </div>

      {state.history.length === 0 && <p className="muted">还没有修改记录。</p>}

      <ul className="history-list">
        {state.history.map((h) => {
          const ops =
            h.action === 'edit'
              ? diffChars(h.prevText ?? '', h.nextText ?? '')
              : diffChars(h.prevText ?? '', '');
          return (
            <li key={h.id} className="history-item">
              <div className="history-item__head">
                <Badge tone={h.scope === 'public' ? 'public' : 'route'}>
                  {h.scope === 'public' ? '公共' : '线路独有'}
                </Badge>
                <strong>{stopName(h.stopId)}</strong>
                <Badge tone="neutral">{h.audience === 'child' ? '儿童版' : '普通版'}</Badge>
                <span className="muted">{routeName(h.routeId)}</span>
                <span className="muted">{formatTime(h.at)}</span>
              </div>
              <p className="history-item__note">
                {h.action === 'restore' ? '↩ ' : '✎ '}
                {h.note}
              </p>
              <DiffView ops={ops} />
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
