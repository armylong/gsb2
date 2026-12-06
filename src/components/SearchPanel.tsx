// 查询面板：出发点、终点、最早时间、目标；以及临时停航 / 推迟靠岸。
import { useState } from 'react';
import { ROUTES, STOPS, STOP_BY_ID, fmt, parseHM } from '../data';
import { sailingKey, type Disruptions, type Query } from '../logic';

export function SearchPanel({
  query, setQuery, disruptions, setDisruptions,
}: {
  query: { origin: string; dest: string; earliest: string; mode: 'fastest' | 'fewest' };
  setQuery: (q: { origin: string; dest: string; earliest: string; mode: 'fastest' | 'fewest' }) => void;
  disruptions: Disruptions;
  setDisruptions: (d: Disruptions) => void;
}) {
  const [routeId, setRouteId] = useState(ROUTES[0].id);
  const [dep, setDep] = useState(ROUTES[0].departures[0]);
  const [delayMin, setDelayMin] = useState(20);
  const route = ROUTES.find((r) => r.id === routeId)!;
  const earliestOk = parseHM(query.earliest) !== null;

  return (
    <section className="card">
      <h2>查行程</h2>
      <div className="row wrap">
        <label>从
          <select value={query.origin} onChange={(e) => setQuery({ ...query, origin: e.target.value })}>
            {STOPS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label>到
          <select value={query.dest} onChange={(e) => setQuery({ ...query, dest: e.target.value })}>
            {STOPS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label>最早
          <input className="tin" value={query.earliest} onChange={(e) => setQuery({ ...query, earliest: e.target.value })} placeholder="如 08:00 或 25:00" />
        </label>
        <label>目标
          <select value={query.mode} onChange={(e) => setQuery({ ...query, mode: e.target.value as 'fastest' | 'fewest' })}>
            <option value="fastest">最快到达</option>
            <option value="fewest">少换船</option>
          </select>
        </label>
        {!earliestOk && <span className="bad">时间格式：HH:MM，小时可超 24（如 25:00 = 次日 01:00）</span>}
      </div>

      <h3>临时调度（停航 / 推迟靠岸）</h3>
      <div className="row wrap">
        <select value={routeId} onChange={(e) => { setRouteId(e.target.value); setDep(ROUTES.find((r) => r.id === e.target.value)!.departures[0]); }}>
          {ROUTES.map((r) => <option key={r.id} value={r.id}>{r.id} {STOP_BY_ID[r.from].name}→{STOP_BY_ID[r.to].name}</option>)}
        </select>
        <select value={dep} onChange={(e) => setDep(Number(e.target.value))}>
          {route.departures.map((d) => <option key={d} value={d}>{fmt(d)} 开</option>)}
        </select>
        <button
          className="tab"
          onClick={() => setDisruptions({ ...disruptions, cancelled: { ...disruptions.cancelled, [sailingKey(routeId, dep)]: true } })}
        >临时停航</button>
        <input className="tin narrow" type="number" min={5} step={5} value={delayMin} onChange={(e) => setDelayMin(Number(e.target.value))} />
        <button
          className="tab"
          onClick={() => setDisruptions({ ...disruptions, delays: { ...disruptions.delays, [sailingKey(routeId, dep)]: delayMin } })}
        >靠岸推迟（分）</button>
        {(Object.keys(disruptions.cancelled).length + Object.keys(disruptions.delays).length > 0) && (
          <button className="tab" onClick={() => setDisruptions({ cancelled: {}, delays: {} })}>全部恢复</button>
        )}
      </div>
      {(Object.keys(disruptions.cancelled).length + Object.keys(disruptions.delays).length > 0) && (
        <ul className="dislist">
          {Object.keys(disruptions.cancelled).map((k) => (
            <li key={k} className="bad">
              停航：{k.split('#')[0]}　{fmt(Number(k.split('#')[1]))} 班
              <button className="tab" onClick={() => {
                const c = { ...disruptions.cancelled }; delete c[k];
                setDisruptions({ ...disruptions, cancelled: c });
              }}>恢复</button>
            </li>
          ))}
          {Object.entries(disruptions.delays).map(([k, v]) => (
            <li key={k} className="warn">
              推迟：{k.split('#')[0]}　{fmt(Number(k.split('#')[1]))} 靠岸 +{v} 分
              <button className="tab" onClick={() => {
                const d = { ...disruptions.delays }; delete d[k];
                setDisruptions({ ...disruptions, delays: d });
              }}>恢复</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export type { Query };
