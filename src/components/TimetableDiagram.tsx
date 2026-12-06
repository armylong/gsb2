// 时刻图：横轴时间（连续两天），纵轴渡口；每条线是一班船。
// 下方按方向列出开船、预计靠岸和各渡口最少转船时间。
import { useState } from 'react';
import { ROUTES, STOPS, STOP_BY_ID, fmt } from '../data';
import { sailingKey, type Disruptions, type Itinerary } from '../logic';

const W = 1560;
const H = 300;
const T_MAX = 2880;
const x = (t: number) => 30 + (t / T_MAX) * (W - 50);
const yOf = (stopIdx: number) => 40 + stopIdx * 75;

const ROUTE_COLORS: Record<string, string> = {
  R1: '#2563eb', R2: '#2563eb', R3: '#059669', R4: '#059669',
  R5: '#d97706', R6: '#d97706', R7: '#7c3aed', R8: '#7c3aed',
};

type Dir = 'all' | 'down' | 'up';

export function TimetableDiagram({ disruptions, plan }: { disruptions: Disruptions; plan: Itinerary | null }) {
  const [dir, setDir] = useState<Dir>('all');
  const stopIdx = new Map(STOPS.map((s, i) => [s.id, i]));
  const planKeys = new Set(plan?.legs.map((l) => sailingKey(l.routeId, l.dep)) ?? []);

  const routes = ROUTES.filter((r) => {
    if (dir === 'all') return true;
    const down = stopIdx.get(r.from)! < stopIdx.get(r.to)!;
    return dir === 'down' ? down : !down;
  });

  return (
    <section className="card">
      <h2>航线与时刻图</h2>
      <div className="row">
        <span>方向：</span>
        {([['all', '全部'], ['down', `顺流（${STOPS[0].name}→${STOPS[3].name}）`], ['up', `逆流（${STOPS[3].name}→${STOPS[0].name}）`]] as [Dir, string][]).map(([d, label]) => (
          <button key={d} className={dir === d ? 'tab active' : 'tab'} onClick={() => setDir(d)}>{label}</button>
        ))}
        <span className="hint">实线=正常班次，红色虚线=已停航，橙色=靠岸被推迟；粗黑边=当前选中方案</span>
      </div>
      <div className="scroll-x">
        <svg width={W} height={H} className="diagram">
          {/* 小时网格 */}
          {Array.from({ length: 25 }, (_, i) => i * 120).map((t) => (
            <g key={t}>
              <line x1={x(t)} y1={25} x2={x(t)} y2={H - 20} stroke={t === 1440 ? '#dc2626' : '#e5e7eb'} strokeWidth={t === 1440 ? 2 : 1} />
              <text x={x(t)} y={15} fontSize={11} textAnchor="middle" fill="#6b7280">{fmt(t)}</text>
            </g>
          ))}
          {/* 渡口行 */}
          {STOPS.map((s, i) => (
            <g key={s.id}>
              <line x1={30} y1={yOf(i)} x2={W - 20} y2={yOf(i)} stroke="#d1d5db" strokeDasharray="3 3" />
              <text x={4} y={yOf(i) + 4} fontSize={12} fontWeight={600}>{s.name}</text>
            </g>
          ))}
          {/* 班次 */}
          {routes.flatMap((r) =>
            r.departures.map((dep) => {
              const key = sailingKey(r.id, dep);
              const cancelled = !!disruptions.cancelled[key];
              const delay = disruptions.delays[key] ?? 0;
              const arr = dep + r.duration;
              const y1 = yOf(stopIdx.get(r.from)!);
              const y2 = yOf(stopIdx.get(r.to)!);
              const inPlan = planKeys.has(key);
              return (
                <g key={key}>
                  {delay > 0 && !cancelled && (
                    <line x1={x(dep)} y1={y1} x2={x(arr + delay)} y2={y2} stroke="#f97316" strokeWidth={inPlan ? 5 : 3}>
                      <title>{r.id} {STOP_BY_ID[r.from].name} {fmt(dep)} 开 → {STOP_BY_ID[r.to].name} {fmt(arr + delay)} 到（靠岸推迟 {delay} 分钟）</title>
                    </line>
                  )}
                  <line
                    x1={x(dep)} y1={y1} x2={x(arr)} y2={y2}
                    stroke={cancelled ? '#dc2626' : ROUTE_COLORS[r.id]}
                    strokeWidth={inPlan ? 5 : 2}
                    strokeDasharray={cancelled ? '6 4' : undefined}
                    opacity={cancelled ? 0.7 : 1}
                    style={inPlan ? { filter: 'drop-shadow(0 0 1px #000)' } : undefined}
                  >
                    <title>{r.id} {STOP_BY_ID[r.from].name} {fmt(dep)} 开 → {STOP_BY_ID[r.to].name} {fmt(arr)} 到{cancelled ? '（已停航）' : ''}</title>
                  </line>
                  {inPlan && (
                    <line x1={x(dep)} y1={y1} x2={x(arr)} y2={y2} stroke="#111827" strokeWidth={7} opacity={0.25} pointerEvents="none" />
                  )}
                </g>
              );
            }),
          )}
        </svg>
      </div>
      {/* 方向时刻表 */}
      <table className="tbl">
        <thead>
          <tr><th>航线</th><th>航程</th><th>通航水位</th><th>开船 → 预计靠岸</th></tr>
        </thead>
        <tbody>
          {routes.map((r) => (
            <tr key={r.id}>
              <td>{r.id} {STOP_BY_ID[r.from].name} → {STOP_BY_ID[r.to].name}</td>
              <td>{r.duration} 分</td>
              <td>{r.waterMin} ~ {r.waterMax} 米</td>
              <td className="deps">
                {r.departures.map((d) => (
                  <span key={d} className={disruptions.cancelled[sailingKey(r.id, d)] ? 'dep cancelled' : 'dep'}>
                    {fmt(d)}→{fmt(d + r.duration + (disruptions.delays[sailingKey(r.id, d)] ?? 0))}
                  </span>
                ))}
              </td>
            </tr>
          ))}
          <tr>
            <td colSpan={4} className="hint">
              各渡口最少转船时间：{STOPS.map((s) => `${s.name} ${s.minTransfer} 分`).join('　')}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
