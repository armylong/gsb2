// Local exfiltration receiver UI. Polls the same-origin Vite middleware and
// shows every probe that reached it, with a prominent separation between
// events fired by the unsafe panel and by the safe panel.

import { useEffect, useMemo, useState } from 'react';

export interface ReceiverEvent {
  id: number;
  ts: number;
  probe: string;
  pos: string | null;
  ch: string | null;
  round: string | null;
  mode: 'safe' | 'unsafe' | 'unknown';
  referer: string;
  ua: string;
}

interface Props {
  refreshKey: number;
}

export function ReceiverPanel({ refreshKey }: Props) {
  const [events, setEvents] = useState<ReceiverEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/events', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { events: ReceiverEvent[] };
        if (!cancelled) {
          setEvents(data.events);
          setError(null);
          setOnline(true);
        }
      } catch (err) {
        if (!cancelled) {
          setOnline(false);
          setError((err as Error).message);
        }
      }
    };
    void load();
    const timer = setInterval(load, 700);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [refreshKey]);

  const clear = async () => {
    await fetch('/api/events', { method: 'DELETE' });
    setEvents([]);
  };

  const unsafeCount = events.filter((e) => e.mode === 'unsafe').length;
  const safeCount = events.filter((e) => e.mode === 'safe').length;

  const grouped = useMemo(() => {
    const byProbe = new Map<string, ReceiverEvent[]>();
    for (const e of events) {
      const list = byProbe.get(e.probe) ?? [];
      list.push(e);
      byProbe.set(e.probe, list);
    }
    return [...byProbe.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [events]);

  return (
    <section className="receiver" data-testid="receiver" aria-label="本地模拟接收端">
      <div className="receiver-head">
        <div>
          <h3>本地模拟接收端</h3>
          <p>
            同源中间件 <code>/api/beacon</code>; 所有探针只落地本机, 不访问任何第三方服务。
            <span className={`led ${online ? 'led-on' : 'led-off'}`} /> {online ? '监听中' : `离线: ${error ?? ''}`}
          </p>
        </div>
        <button type="button" className="button-secondary" onClick={() => void clear()} data-testid="receiver-clear">
          清空记录
        </button>
      </div>

      <div className="receiver-stats">
        <div className="stat stat-unsafe" data-testid="stat-unsafe">
          <span className="stat-num">{unsafeCount}</span>
          <span className="stat-label">未设防面板外泄请求</span>
        </div>
        <div className="stat stat-safe" data-testid="stat-safe">
          <span className="stat-num">{safeCount}</span>
          <span className="stat-label">安全面板外泄请求</span>
        </div>
        <div className="stat" data-testid="stat-total">
          <span className="stat-num">{events.length}</span>
          <span className="stat-label">累计请求</span>
        </div>
      </div>

      {events.length === 0 ? (
        <p className="receiver-empty" data-testid="receiver-empty">
          暂无记录。切换到「未设防」面板并应用一条恶意皮肤, 外泄请求会出现在这里。
        </p>
      ) : (
        <>
          <div className="receiver-groups">
            {grouped.map(([probe, list]) => (
              <div key={probe} className="receiver-group">
                <span className="receiver-probe">{probe}</span>
                <span className="receiver-count">× {list.length}</span>
              </div>
            ))}
          </div>
          <ul className="receiver-log" data-testid="receiver-log">
            {events
              .slice()
              .reverse()
              .slice(0, 40)
              .map((e) => (
                <li key={e.id} className={`log-line log-${e.mode}`}>
                  <span className="log-time">{new Date(e.ts).toLocaleTimeString()}</span>
                  <span className={`log-mode log-mode-${e.mode}`}>{modeLabel(e.mode)}</span>
                  <span className="log-probe">{e.probe}</span>
                  {e.pos ? <span className="log-detail">pos={e.pos}</span> : null}
                  {e.ch ? <span className="log-detail">ch={decodeURIComponent(e.ch)}</span> : null}
                  {e.round ? <span className="log-detail">round={e.round}</span> : null}
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  );
}

function modeLabel(mode: ReceiverEvent['mode']): string {
  if (mode === 'unsafe') return '未设防';
  if (mode === 'safe') return '安全';
  return '未知';
}
