import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_PROGRAM_ID, getProgram, PROGRAMS } from './domain/programs';
import { ensureShow, listConfigs, readConfig, readScreen, resetShow } from './sync/store';
import { ControlPage } from './pages/ControlPage';
import { DisplayPage } from './pages/DisplayPage';

interface Route {
  kind: 'home' | 'control' | 'display';
  showId: string;
  programId: string | null;
}

function parseRoute(): Route {
  const hash = window.location.hash.replace(/^#/, '');
  const [path, query = ''] = hash.split('?');
  const parts = path.split('/').filter(Boolean);
  const params = new URLSearchParams(query);
  const queryProgram = params.get('program');
  if (parts[0] === 'control' && parts[1]) {
    return {
      kind: 'control',
      showId: decodeURIComponent(parts[1]),
      programId: queryProgram ?? (parts[2] ? decodeURIComponent(parts[2]) : null),
    };
  }
  if ((parts[0] === 'show' || parts[0] === 'display') && parts[1]) {
    return { kind: 'display', showId: decodeURIComponent(parts[1]), programId: null };
  }
  return { kind: 'home', showId: '', programId: null };
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute());

  useEffect(() => {
    if (!window.location.hash) window.location.hash = '#/';
    const onHash = () => setRoute(parseRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (route.kind === 'control') {
    // 控制端可以直接用编号开场；带演示 id 时用该演示初始化。
    const config = readConfig(route.showId) ?? ensureShow(route.showId, route.programId ?? DEFAULT_PROGRAM_ID);
    return <ControlPage showId={route.showId} programId={config.programId} />;
  }

  if (route.kind === 'display') {
    const config = readConfig(route.showId);
    if (!config) {
      return (
        <main className="display-shell">
          <div className="display-wait" data-testid="display-unconfigured">
            <h1>场次 {route.showId} 还没有开始</h1>
            <p>请先在控制端打开这个编号并发布第一步，再刷新这个展示窗口。</p>
          </div>
        </main>
      );
    }
    return <DisplayPage showId={route.showId} programId={config.programId} />;
  }

  return <HomePage />;
}

function HomePage() {
  const [showId, setShowId] = useState('101');
  const [programId, setProgramId] = useState(DEFAULT_PROGRAM_ID);
  const [version, setVersion] = useState(0);
  const shows = useMemo(() => {
    void version;
    return listConfigs().sort((a, b) => b.updatedAt - a.updatedAt);
  }, [version]);

  const start = (kind: 'control' | 'display') => {
    const id = showId.trim() || '101';
    ensureShow(id, programId);
    const target = kind === 'control' ? `#/control/${id}` : `#/show/${id}`;
    if (kind === 'control') window.location.hash = target;
    else window.open(`${window.location.pathname}${target}`, '_blank', 'noopener');
    setVersion((v) => v + 1);
  };

  return (
    <main className="home-shell" data-testid="home-page">
      <header className="home-hero">
        <p className="home-hero__eyebrow">科学演示 · 本地双屏</p>
        <h1>控制端讲解，展示端只放给小朋友看</h1>
        <p className="home-hero__sub">
          控制和展示各开一个浏览器窗口。控制端先翻看，按一下才推给展示端；进度按演示编号隔离。
        </p>
      </header>

      <section className="panel home-start">
        <header className="panel__head">
          <h2>开始一场演示</h2>
          <span className="panel__hint">编号相同才互相同步</span>
        </header>
        <div className="home-start__row">
          <label className="field field--inline">
            <span>演示编号</span>
            <input
              value={showId}
              onChange={(event) => setShowId(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
              placeholder="例如 101"
              data-testid="home-show-id"
            />
          </label>
          <div className="program-picker" data-testid="home-programs">
            {PROGRAMS.map((program) => (
              <button
                key={program.id}
                type="button"
                className={`program-card ${program.id === programId ? 'is-active' : ''}`}
                onClick={() => setProgramId(program.id)}
                data-testid={`home-program-${program.id}`}
              >
                <span className="program-card__badge">{program.badge}</span>
                <span className="program-card__title">{program.title}</span>
                <span className="program-card__sub">{program.description}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="button-row">
          <button
            type="button"
            className="button button--primary"
            onClick={() => start('control')}
            data-testid="home-open-control"
          >
            打开控制端
          </button>
          <button
            type="button"
            className="button button--ghost"
            onClick={() => start('display')}
            data-testid="home-open-display"
          >
            打开展示端
          </button>
        </div>
        <p className="panel__foot">
          提示：先在控制端点「推送到展示端」，再打开展示窗口；展示端重新打开也会回到最后一次发布的画面。
        </p>
      </section>

      <section className="panel" data-testid="home-shows">
        <header className="panel__head">
          <h2>已建立的场次</h2>
          <span className="panel__hint">{shows.length} 个</span>
        </header>
        {shows.length === 0 && <p className="panel__empty">还没有场次。</p>}
        <ul className="show-list">
          {shows.map((show) => {
            const program = getProgram(show.programId);
            const screen = readScreen(show.showId);
            return (
              <li key={show.showId} className="show-row" data-testid={`show-row-${show.showId}`}>
                <div>
                  <span className="show-row__id">场次 {show.showId}</span>
                  <span className="show-row__program">
                    {program.title} · {program.badge}
                  </span>
                  <span className="show-row__state">
                    {screen ? `已发布 v${screen.revision} · 第 ${screen.stepIndex + 1} 步` : '尚未发布'}
                  </span>
                </div>
                <div className="show-row__actions">
                  <a
                    className="button button--small"
                    href={`#/control/${show.showId}`}
                    data-testid={`open-control-${show.showId}`}
                  >
                    控制端
                  </a>
                  <a
                    className="button button--small button--ghost"
                    href={`#/show/${show.showId}`}
                    target="_blank"
                    rel="noreferrer"
                    data-testid={`open-display-${show.showId}`}
                  >
                    展示端
                  </a>
                  <button
                    type="button"
                    className="button button--small button--danger"
                    onClick={() => {
                      resetShow(show.showId, show.programId);
                      setVersion((v) => v + 1);
                    }}
                    data-testid={`reset-show-${show.showId}`}
                  >
                    重置本场
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <p className="panel__foot">重置只清空这一场；其他编号的场次继续演示。</p>
      </section>
    </main>
  );
}
