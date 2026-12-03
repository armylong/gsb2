import { useEngine } from './useEngine';
import { TopBar } from './components/TopBar';
import { DocTabs } from './components/DocTabs';
import { StatusStrip } from './components/StatusStrip';
import { OutlineEditor } from './components/OutlineEditor';
import { ActionPanel } from './components/ActionPanel';
import { PeerList } from './components/PeerList';
import { EventLog } from './components/EventLog';
import { Guide } from './components/Guide';
import { RecoveryBanner } from './components/RecoveryBanner';
import { CrashOverlay } from './components/CrashOverlay';

export default function App() {
  const snap = useEngine();

  return (
    <div className="app">
      <TopBar snap={snap} />
      <Guide />
      <div style={{ height: 14 }} />
      <DocTabs snap={snap} />
      <RecoveryBanner snap={snap} />
      <StatusStrip snap={snap} />
      <div className="layout">
        <div>
          <OutlineEditor snap={snap} />
        </div>
        <div>
          <ActionPanel snap={snap} />
          <PeerList snap={snap} />
          <EventLog snap={snap} />
        </div>
      </div>
      {snap.crashed && <CrashOverlay />}
    </div>
  );
}
