import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { VIEW_DOCS, type ViewDoc, type ViewId } from '../content/content';
import { GuardedChannel, browserScheduler } from '../lib/gate';
import { ledger } from '../lib/ledger';
import { matrix } from '../lib/matrix';
import { lab } from '../lib/bridge';
import { useStageHandle } from '../lib/useStageHandle';
import { EXAMPLE_META, TIMING, type PaneSide, type MotionProfile } from '../lib/timing';
import { StagePane } from '../components/StagePane';
import { PlayIcon, ResetIcon } from '../components/Icons';

function DocBody({ doc }: { doc: ViewDoc }) {
  return (
    <div className="view-doc">
      <p className="view-doc__lead">{doc.lead}</p>
      {doc.sections.map((section) => (
        <section className="doc-section" key={section.heading}>
          <h4>{section.heading}</h4>
          {section.paragraphs?.map((p) => (
            <p key={p}>{p}</p>
          ))}
          {section.bullets && (
            <ul className="doc-bullets">
              {section.bullets.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
          {section.table && (
            <div className="doc-table-wrap">
              <table className="doc-table">
                <thead>
                  <tr>
                    {section.table.headers.map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {section.table.rows.map((row) => (
                    <tr key={row[0]}>
                      {row.map((cell, i) => (
                        <td key={i}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {section.links && (
            <p className="doc-links">
              {section.links.map((link) => (
                <a className="btn btn--link" key={link.href + link.label} href={link.href}>
                  {link.label}
                </a>
              ))}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}

function ViewsPane({ side }: { side: PaneSide }) {
  const cellId = `views:${side}`;
  const [profile, setProfileState] = useState<MotionProfile>(side);
  const [active, setActive] = useState<ViewId>('overview');
  const [nonce, setNonce] = useState(0);

  const profileRef = useRef(profile);
  profileRef.current = profile;
  const activeRef = useRef(active);
  activeRef.current = active;
  const tabListRef = useRef<HTMLDivElement>(null);

  const channelRef = useRef<GuardedChannel | null>(null);
  if (channelRef.current === null) {
    channelRef.current = new GuardedChannel(browserScheduler, {
      onSettle: (gen, reason) => {
        const view = VIEW_DOCS.find((v) => v.id === activeRef.current);
        matrix.set({
          id: cellId,
          ready: true,
          target: `视图「${view?.tab ?? ''}」已到达 · ${
            reason === 'mode-switch' ? '中途切换结算' : reason === 'instant' ? '即时落点' : '进场完成'
          } · 可操作`,
        });
        ledger.log({
          example: 'views',
          side,
          kind: 'settle',
          ready: true,
          gen,
          text: `[${side === 'full' ? '普通栏' : '减少栏'}] 视图切换落定到「${
            view?.tab ?? activeRef.current
          }」（${reason}，代际 #${gen}）· 内容完整，可继续操作。`,
        });
      },
      onStale: (staleGen, currentGen) => {
        ledger.log({
          example: 'views',
          side,
          kind: 'stale',
          gen: staleGen,
          text: `[${side === 'full' ? '普通栏' : '减少栏'}] 过期的视图进场通知 #${staleGen} 到达，当前代际 #${currentGen}：已丢弃，视图保持最后一次选择。`,
        });
      },
    });
  }
  const channel = channelRef.current;

  const runTransition = (view: ViewId, kind: 'select' | 'replay') => {
    const gen = channel.begin();
    if (kind === 'select') setActive(view);
    setNonce((n) => n + 1);
    const tab = VIEW_DOCS.find((v) => v.id === view)?.tab ?? view;
    matrix.set({
      id: cellId,
      ready: false,
      target: kind === 'replay' ? `重播「${tab}」进场动画…` : `切换到「${tab}」…`,
    });
    ledger.log({
      example: 'views',
      side,
      kind: 'action',
      gen,
      text:
        kind === 'replay'
          ? `[${side === 'full' ? '普通栏' : '减少栏'}] 重播当前视图「${tab}」的进场动画（剖面=${profileRef.current}）。`
          : `[${side === 'full' ? '普通栏' : '减少栏'}] 请求切换视图到「${tab}」（代际 #${gen}，剖面=${profileRef.current}）。`,
    });
    channel.schedule(gen, TIMING[profileRef.current].viewEnterMs);
  };

  // 本栏剖面在过渡中途被切到减少（零时长）时，立即结算当前进场。
  useEffect(() => {
    if (profile === 'reduced') channel.landCurrent('mode-switch');
  }, [profile, channel]);

  useStageHandle(cellId, {
    dispatch: (action) => {
      if (action.type === 'select') runTransition(action.view, 'select');
      else runTransition(activeRef.current, 'replay');
    },
    reset: () => {
      channel.invalidate();
      setActive('overview');
      setNonce((n) => n + 1);
      setProfileState(side);
      matrix.reset(cellId, '概览视图 · 已就绪');
    },
    setProfile: (p) => setProfileState(p),
  });

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const ids = VIEW_DOCS.map((v) => v.id);
    const index = ids.indexOf(active);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % ids.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      nextIndex = (index - 1 + ids.length) % ids.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = ids.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextId = ids[nextIndex];
    runTransition(nextId, 'select');
    tabListRef.current
      ?.querySelector<HTMLButtonElement>(`[data-view-tab="${nextId}"]`)
      ?.focus();
  };

  const doc = VIEW_DOCS.find((v) => v.id === active) ?? VIEW_DOCS[0];
  const enterMs = TIMING[profile].viewEnterMs;

  return (
    <StagePane
      id={cellId}
      profile={profile}
      title={side === 'full' ? '普通动效版' : '减少动态版'}
      subtitle={side === 'full' ? '300ms 滑入 + 淡入，可观察中途竞态' : '进场时长归零，内容即时完整到达'}
      onProfileChange={setProfileState}
    >
      <div
        className="tablist"
        role="tablist"
        aria-label={`${side === 'full' ? '普通栏' : '减少栏'}视图切换`}
        ref={tabListRef}
        onKeyDown={onTabKeyDown}
      >
        {VIEW_DOCS.map((v) => {
          const selected = active === v.id;
          return (
            <button
              key={v.id}
              type="button"
              role="tab"
              id={`views-tab-${side}-${v.id}`}
              className={`tab ${selected ? 'is-selected' : ''}`}
              aria-selected={selected}
              aria-controls={`views-panel-${side}`}
              tabIndex={selected ? 0 : -1}
              data-view-tab={v.id}
              onClick={() => runTransition(v.id, 'select')}
            >
              {v.tab}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`views-panel-${side}`}
        aria-labelledby={`views-tab-${side}-${active}`}
        tabIndex={0}
        className="view-panel"
        key={`${active}-${nonce}`}
        style={{ ['--view-ms' as string]: `${enterMs}ms` }}
      >
        <h3 className="view-panel__title">{doc.title}</h3>
        <DocBody doc={doc} />
      </div>
    </StagePane>
  );
}

export function ViewsSection() {
  const meta = EXAMPLE_META.views;
  return (
    <section className="example-card chrome-anim" id={meta.anchor} aria-labelledby="views-title">
      <header className="example-card__head">
        <div className="example-card__heading">
          <span className="example-index">{meta.index}</span>
          <div>
            <h2 id="views-title">{meta.title}</h2>
            <p>{meta.question}</p>
          </div>
        </div>
        <div className="example-card__actions">
          <div className="sync-bar" role="group" aria-label="视图切换两栏同步工具条">
            <button
              type="button"
              className="btn btn--primary"
              data-sync="views-select-compare"
              onClick={() => lab.dispatchPair('views', { type: 'select', view: 'compare' })}
            >
              同步：数据对照
            </button>
            <button
              type="button"
              className="btn"
              data-sync="views-select-settings"
              onClick={() => lab.dispatchPair('views', { type: 'select', view: 'settings' })}
            >
              同步：设置说明
            </button>
            <button
              type="button"
              className="btn"
              data-sync="views-race"
              title="同一拍连切三个视图，最后一次选择生效，过期进场通知入记录"
              onClick={() => {
                lab.dispatchPair('views', { type: 'select', view: 'overview' });
                lab.dispatchPair('views', { type: 'select', view: 'compare' });
                lab.dispatchPair('views', { type: 'select', view: 'settings' });
              }}
            >
              <Bolt />
              连切三格
            </button>
            <button
              type="button"
              className="btn"
              data-sync="views-replay"
              onClick={() => lab.dispatchPair('views', { type: 'replay' })}
            >
              <PlayIcon size={14} />
              重播动画
            </button>
          </div>
          <button
            type="button"
            className="btn btn--ghost example-reset"
            data-reset="views"
            onClick={() => lab.resetExample('views')}
          >
            <ResetIcon size={14} />
            重置本例
          </button>
        </div>
        <p className="sync-hint">{meta.syncHint}；标签页支持 ← → 方向键与 Home / End。</p>
      </header>
      <div className="compare-grid">
        <ViewsPane side="full" />
        <ViewsPane side="reduced" />
      </div>
    </section>
  );
}

function Bolt() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M13 2 3 14h7l-1 8 10-12h-7z" />
    </svg>
  );
}
