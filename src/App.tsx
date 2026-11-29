import { useState } from 'react';
import { StoreProvider, useStore } from './store';
import { Toolbar } from './components/Toolbar';
import { RouteColumn } from './components/RouteColumn';
import { StopEditor } from './components/StopEditor';
import { Simulator } from './components/Simulator';
import { OrderEditor } from './components/OrderEditor';
import { SettingsModal } from './components/SettingsModal';
import { HistoryModal } from './components/HistoryModal';
import { ImportModal } from './components/ImportModal';
import type { ModalKind } from './types';

function Workbench() {
  const { state } = useStore();
  const [modal, setModal] = useState<ModalKind>(null);
  const [editing, setEditing] = useState<{ stopId: string; routeId: string | null } | null>(
    null,
  );

  return (
    <div className="app">
      <Toolbar
        onOpen={(kind) => {
          if (kind === 'settings') setModal({ kind: 'settings' });
          if (kind === 'import') setModal({ kind: 'import' });
          if (kind === 'history') setModal({ kind: 'history' });
        }}
      />

      <main className="route-grid">
        {state.routes.map((route) => (
          <RouteColumn
            key={route.id}
            route={route}
            onOpenStop={(stopId, routeId) => setEditing({ stopId, routeId })}
            onReorder={(routeId) => setModal({ kind: 'order', routeId })}
            onSimulate={(routeId) => setModal({ kind: 'simulator', routeId })}
          />
        ))}
      </main>

      <footer className="app-footer">
        公共停靠点同时出现在两条线路中；编辑前可用「预览本次修改」确认影响范围。
      </footer>

      {editing && (
        <StopEditor
          stopId={editing.stopId}
          initialRouteId={editing.routeId}
          onClose={() => setEditing(null)}
          onSimulate={(stopId) => {
            setEditing(null);
            setModal({ kind: 'simulator', stopId });
          }}
        />
      )}

      {modal?.kind === 'simulator' && (
        <Simulator
          startStopId={modal.stopId}
          initialRouteId={modal.routeId}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === 'order' && (
        <OrderEditor routeId={modal.routeId} onClose={() => setModal(null)} />
      )}
      {modal?.kind === 'settings' && <SettingsModal onClose={() => setModal(null)} />}
      {modal?.kind === 'history' && <HistoryModal onClose={() => setModal(null)} />}
      {modal?.kind === 'import' && <ImportModal onClose={() => setModal(null)} />}
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <Workbench />
    </StoreProvider>
  );
}
