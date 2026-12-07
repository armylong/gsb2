import { useEffect, useState } from 'react';
import { Attempt, MICS, ZeroSession, randomZeroDiv, micById, uid } from './model';
import { loadAttempts, loadZeros, saveAttempts, saveZeros } from './storage';
import ExploreTab from './tabs/ExploreTab';
import ZeroTab from './tabs/ZeroTab';
import MeasureTab from './tabs/MeasureTab';
import CompareTab from './tabs/CompareTab';
import SummaryTab from './tabs/SummaryTab';

const TABS: [string, string][] = [
  ['explore', '认识刻度'],
  ['zero', '合拢校零'],
  ['measure', '测量样品'],
  ['compare', '双尺对照'],
  ['summary', '练习小结'],
];

function initZeros(): Record<string, ZeroSession> {
  const z = loadZeros();
  for (const m of MICS) {
    if (!z[m.id]) {
      z[m.id] = { id: uid(), micId: m.id, zr: 0, ts: Date.now(), source: '初始（无零偏）' };
    }
  }
  return z;
}

export default function App() {
  const [tab, setTab] = useState('explore');
  const [zeros, setZeros] = useState<Record<string, ZeroSession>>(initZeros);
  const [attempts, setAttempts] = useState<Attempt[]>(loadAttempts);

  useEffect(() => saveZeros(zeros), [zeros]);
  useEffect(() => saveAttempts(attempts), [attempts]);

  /** 写入一条新的校零记录并返回（测量页可立即快照使用） */
  const applyZero = (micId: string, zr: number, source: string): ZeroSession => {
    const zs: ZeroSession = { id: uid(), micId, zr, ts: Date.now(), source };
    setZeros((prev) => ({ ...prev, [micId]: zs }));
    return zs;
  };

  const recalibrate = (micId: string) => {
    applyZero(micId, randomZeroDiv(micById(micId)), '手动重新校零');
  };

  const addAttempt = (a: Attempt) => setAttempts((prev) => [...prev, a]);
  const toggleIncluded = (id: string) =>
    setAttempts((prev) => prev.map((a) => (a.id === id ? { ...a, included: !a.included } : a)));
  const removeAttempt = (id: string) => setAttempts((prev) => prev.filter((a) => a.id !== id));
  const clearAttempts = () => setAttempts([]);

  return (
    <div className="app">
      <header>
        <h1>外径千分尺读数练习</h1>
        <nav>
          {TABS.map(([id, label]) => (
            <button
              key={id}
              className={tab === id ? 'tab active' : 'tab'}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main>
        {tab === 'explore' && <ExploreTab />}
        {tab === 'zero' && <ZeroTab zeros={zeros} recalibrate={recalibrate} />}
        {tab === 'measure' && (
          <MeasureTab zeros={zeros} applyZero={applyZero} addAttempt={addAttempt} goto={setTab} />
        )}
        {tab === 'compare' && <CompareTab zeros={zeros} attempts={attempts} />}
        {tab === 'summary' && (
          <SummaryTab
            attempts={attempts}
            toggleIncluded={toggleIncluded}
            removeAttempt={removeAttempt}
            clearAttempts={clearAttempts}
          />
        )}
      </main>
    </div>
  );
}
