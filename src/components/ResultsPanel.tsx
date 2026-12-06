// 结果面板：可行行程列表（含等船位置）、水位挡掉的班次、
// 已选方案在停航/推迟后的复核，以及修改前后文本下载。
import { ROUTE_BY_ID, STOP_BY_ID, fmt, type WaterPoint } from '../data';
import {
  checkWindow, download, planText, recheckText,
  type Itinerary, type Query, type RecheckResult, type SearchResult,
} from '../logic';

export interface SavedPlan {
  query: Query;
  itinerary: Itinerary;
  text: string; // 保存那一刻生成的“修改前”文本
}

export function ResultsPanel({
  query, result, water, saved, recheck, onSelect,
}: {
  query: Query;
  result: SearchResult;
  water: WaterPoint[];
  saved: SavedPlan | null;
  recheck: RecheckResult | null;
  onSelect: (p: SavedPlan) => void;
}) {
  return (
    <section className="card">
      <h2>可行行程（{query.mode === 'fastest' ? '最快到达' : '少换船'}优先）</h2>
      {result.plans.length === 0 && <p className="bad">当前水位与调度下没有能走通的行程。</p>}
      {result.plans.map((p, i) => (
        <div key={i} className="plan">
          <div className="row">
            <b>方案 {i + 1}</b>
            <span>{fmt(p.arrival)} 到达</span>
            <span>换乘 {p.transfers} 次</span>
            <button
              className="tab"
              onClick={() => onSelect({ query, itinerary: p, text: planText('修改前方案', query, p, water) })}
            >选为我的方案</button>
          </div>
          <ol>
            {p.legs.map((leg, j) => {
              const r = ROUTE_BY_ID[leg.routeId];
              const wc = checkWindow(water, r, leg.dep, leg.arr);
              const next = p.legs[j + 1];
              return (
                <li key={j}>
                  {fmt(leg.dep)} {STOP_BY_ID[leg.from].name} 开（{r.id}）→ {fmt(leg.arr)} {STOP_BY_ID[leg.to].name} 到
                  {!wc.ok && <span className="bad">（{wc.phase}水位超限！）</span>}
                  {next && (
                    <div className="hint">
                      　在{STOP_BY_ID[leg.to].name}等船 {next.dep - leg.arr} 分钟（最少转船 {STOP_BY_ID[leg.to].minTransfer} 分）
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      ))}

      {result.waterBlocked.length > 0 && (
        <div className="note">
          <b>水位影响：</b>以下班次全程不满足通航水位，已自动排除——
          <ul>
            {result.waterBlocked.map((b, i) => (
              <li key={i}>
                {b.routeId} {fmt(b.dep)} 班：{b.check.phase}（{fmt(b.check.time!)}）水位 {b.check.level!.toFixed(2)} 米，{b.check.bound}
              </li>
            ))}
          </ul>
        </div>
      )}

      {saved && recheck && (
        <div className={recheck.ok ? 'note okbox' : 'note badbox'}>
          <h3>我的方案复核（随水位 / 停航 / 推迟实时更新）</h3>
          {recheck.ok ? (
            <p>✅ {saved.itinerary.legs.length} 班船仍能走通，{fmt(saved.itinerary.arrival)} 到达。</p>
          ) : (
            <>
              <p>❌ 从第 {recheck.break!.legIndex + 1} 班开始接不上：{recheck.break!.reason}</p>
              <p>断点时人在{STOP_BY_ID[recheck.stuckAt!.stop].name}（{fmt(recheck.stuckAt!.time)}）。</p>
              {recheck.destReachable ? (
                <p>改道仍能到{STOP_BY_ID[saved.query.dest].name}，最早 {fmt(recheck.reachable!.find((r) => r.stop === saved.query.dest)!.time)}（可在上面重新挑一个方案）。</p>
              ) : (
                <p>
                  {STOP_BY_ID[saved.query.dest].name}已不可达。
                  最后能到：{recheck.furthest ? STOP_BY_ID[recheck.furthest].name : '原地'}。
                </p>
              )}
              {recheck.reachable && recheck.reachable.length > 0 && (
                <p className="hint">从断点还能到：{recheck.reachable.map((r) => `${STOP_BY_ID[r.stop].name}（${fmt(r.time)}）`).join('、')}</p>
              )}
            </>
          )}
          <div className="row">
            <button className="tab" onClick={() => download('修改前方案.txt', saved.text)}>下载修改前方案</button>
            <button className="tab" onClick={() => download('修改后复核.txt', recheckText('修改后复核', saved.query, saved.itinerary, recheck))}>下载修改后复核</button>
            <button
              className="tab"
              onClick={() => download('课堂核对-修改前后.txt', `${saved.text}\n\n${'='.repeat(40)}\n\n${recheckText('修改后复核', saved.query, saved.itinerary, recheck)}\n`)}
            >下载前后对比（一份文件）</button>
          </div>
        </div>
      )}
    </section>
  );
}
