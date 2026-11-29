import type { Route } from '../types';
import { useStore } from '../store';
import { validateRouteSequence } from '../lib/validate';
import { Badge } from './Badge';

interface RouteColumnProps {
  route: Route;
  onOpenStop: (stopId: string, routeId: string) => void;
  onReorder: (routeId: string) => void;
  onSimulate: (routeId: string) => void;
}

export function RouteColumn({ route, onOpenStop, onReorder, onSimulate }: RouteColumnProps) {
  const { state } = useStore();
  const issues = validateRouteSequence(route, state.stops);

  return (
    <section className="route-col">
      <header className="route-col__head">
        <div>
          <h2>{route.name}</h2>
          <p className="route-col__desc">{route.description}</p>
        </div>
        <div className="route-col__actions">
          <button className="btn btn--small" onClick={() => onSimulate(route.id)}>
            模拟翻阅
          </button>
          <button className="btn btn--small btn--ghost" onClick={() => onReorder(route.id)}>
            调整顺序
          </button>
        </div>
      </header>

      {issues.length > 0 && (
        <div className="issue-box issue-box--compact">
          {issues.map((iss, i) => (
            <span key={i} className="issue-line">
              <Badge tone={iss.type === 'dangling' ? 'danger' : 'missing'}>
                {iss.type === 'dangling' ? '断链' : '重复'}
              </Badge>
              {iss.message}
            </span>
          ))}
        </div>
      )}

      <ol className="stop-list">
        {route.stopCodes.map((code, i) => {
          const stop = state.stops.find((s) => s.code === code);
          if (!stop) {
            return (
              <li key={`${code}-${i}`} className="stop-card stop-card--broken">
                <span className="stop-card__index">{i + 1}</span>
                <div>
                  <Badge tone="danger">断链</Badge>
                  <p>编号 {code} 指向不存在的停靠点</p>
                  <button className="btn btn--small" onClick={() => onReorder(route.id)}>
                    去修复顺序
                  </button>
                </div>
              </li>
            );
          }

          const override = route.overrides.find((o) => o.stopId === stop.id);
          const overrideVersions = [
            override?.speech.normal ? '普通版' : null,
            override?.speech.child ? '儿童版' : null,
          ].filter(Boolean);
          const missingChild = !stop.speech.child && !override?.speech.child;

          return (
            <li
              key={`${code}-${i}`}
              className="stop-card"
              onClick={() => onOpenStop(stop.id, route.id)}
            >
              <span className="stop-card__index">{i + 1}</span>
              <div className="stop-card__body">
                <div className="stop-card__title">
                  <span className="sim-code">{stop.code}</span>
                  <strong>{stop.title}</strong>
                </div>
                <div className="stop-card__badges">
                  {overrideVersions.length > 0 && (
                    <Badge tone="route">线路独有 · {overrideVersions.join('、')}</Badge>
                  )}
                  {missingChild && <Badge tone="missing">缺儿童版</Badge>}
                  {!stop.speech.normal && !override?.speech.normal && (
                    <Badge tone="missing">缺普通版</Badge>
                  )}
                </div>
              </div>
              <span className="stop-card__chevron">›</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
