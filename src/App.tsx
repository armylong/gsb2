import { useMemo, useState } from 'react';
import { DEFAULT_WATER, PRESETS, parseHM, type WaterPoint } from './data';
import {
  EMPTY_DISRUPTIONS, recheck, search,
  type Disruptions, type Query,
} from './logic';
import { TimetableDiagram } from './components/TimetableDiagram';
import { WaterChart } from './components/WaterChart';
import { SearchPanel } from './components/SearchPanel';
import { ResultsPanel, type SavedPlan } from './components/ResultsPanel';

export default function App() {
  const [query, setQuery] = useState({ origin: 'A', dest: 'D', earliest: '08:00', mode: 'fastest' as 'fastest' | 'fewest' });
  const [water, setWater] = useState<WaterPoint[]>(DEFAULT_WATER);
  const [disruptions, setDisruptions] = useState<Disruptions>(EMPTY_DISRUPTIONS);
  const [saved, setSaved] = useState<SavedPlan | null>(null);
  const [presetNote, setPresetNote] = useState<string | null>(null);

  const parsed: Query | null = useMemo(() => {
    const t = parseHM(query.earliest);
    if (t === null || query.origin === query.dest) return null;
    return { origin: query.origin, dest: query.dest, earliest: t, mode: query.mode };
  }, [query]);

  const result = useMemo(
    () => (parsed ? search(parsed, water, disruptions) : { plans: [], waterBlocked: [] }),
    [parsed, water, disruptions],
  );

  // 已选方案随水位/调度实时复核
  const rc = useMemo(
    () => (saved ? recheck(saved.itinerary, saved.query, water, disruptions) : null),
    [saved, water, disruptions],
  );

  function applyPreset(i: number) {
    const p = PRESETS[i];
    setQuery({ origin: p.origin, dest: p.dest, earliest: p.earliest, mode: p.mode });
    setWater(p.water.map((w) => ({ ...w })));
    setDisruptions(EMPTY_DISRUPTIONS);
    setSaved(null);
    setPresetNote(p.note);
  }

  return (
    <div className="page">
      <header>
        <h1>渡口转乘演练（全部虚构数据）</h1>
        <div className="row wrap">
          {PRESETS.map((p, i) => (
            <button key={i} className="tab" onClick={() => applyPreset(i)}>{p.label}</button>
          ))}
          <button className="tab" onClick={() => { setWater(DEFAULT_WATER); setDisruptions(EMPTY_DISRUPTIONS); setSaved(null); setPresetNote(null); }}>
            恢复默认水位与调度
          </button>
        </div>
        {presetNote && <p className="note">{presetNote}</p>}
      </header>

      <SearchPanel query={query} setQuery={(q) => { setQuery(q); }} disruptions={disruptions} setDisruptions={setDisruptions} />

      {parsed && (
        <ResultsPanel
          query={parsed}
          result={result}
          water={water}
          saved={saved}
          recheck={rc}
          onSelect={setSaved}
        />
      )}

      <TimetableDiagram disruptions={disruptions} plan={saved?.itinerary ?? result.plans[0] ?? null} />
      <WaterChart water={water} setWater={setWater} plan={saved?.itinerary ?? result.plans[0] ?? null} />

      <footer className="hint">
        本页所有地名、航线、钟点、水位均为课堂虚构。时间轴连续两天，超过 24:00 的时刻（如 25:00）表示次日凌晨。
      </footer>
    </div>
  );
}
