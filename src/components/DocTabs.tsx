import type { Snapshot } from '../types';
import { engine } from '../useEngine';

interface Props {
  snap: Snapshot;
}

export function DocTabs({ snap }: Props) {
  return (
    <div className="doc-tabs">
      {snap.docs.map((d) => (
        <button
          key={d.id}
          className={`doc-tab ${d.id === snap.currentDocId ? 'active' : ''}`}
          onClick={() => engine.setCurrentDoc(d.id)}
        >
          {d.isPractice && '📄 '}
          {d.name}
          <span className="v">v{d.version}</span>
        </button>
      ))}
    </div>
  );
}
