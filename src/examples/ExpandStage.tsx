import { useEffect, useReducer, useRef, useState } from 'react';
import { FAQ_ITEMS, type FaqItem } from '../content/content';
import { GuardedChannel, browserScheduler, type SettleReason } from '../lib/gate';
import { ledger } from '../lib/ledger';
import { matrix } from '../lib/matrix';
import { lab } from '../lib/bridge';
import { useStageHandle } from '../lib/useStageHandle';
import { EXAMPLE_META, TIMING, reasonLabel, type MotionProfile, type PaneSide } from '../lib/timing';
import { StagePane } from '../components/StagePane';
import { ChevronIcon, ResetIcon } from '../components/Icons';

type ItemPhase = 'closed' | 'opening' | 'open' | 'closing';

interface ItemUi {
  /** 最后一次操作要求的逻辑展开状态（事实层）。 */
  open: boolean;
  /** 当前视觉相位（表现层，驱动高度过渡与 inert）。 */
  phase: ItemPhase;
  /** 该条目当前代际。 */
  gen: number;
}

const initialItems = (): Record<string, ItemUi> =>
  Object.fromEntries(FAQ_ITEMS.map((item) => [item.id, { open: false, phase: 'closed' as ItemPhase, gen: 0 }]));

const sideName = (side: PaneSide) => (side === 'full' ? '普通栏' : '减少栏');

function ExpandPane({ side }: { side: PaneSide }) {
  const cellId = `expand:${side}`;
  const [profile, setProfileState] = useState<MotionProfile>(side);
  const itemsRef = useRef<Record<string, ItemUi>>(initialItems());
  const [, bump] = useReducer((n: number) => n + 1, 0);

  const profileRef = useRef(profile);
  profileRef.current = profile;
  const triggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const collapseRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // 每个条目一条独立代际通道：不同条目的动画互不作废。
  const channelsRef = useRef<Map<string, GuardedChannel> | null>(null);
  if (channelsRef.current === null) {
    const map = new Map<string, GuardedChannel>();
    for (const item of FAQ_ITEMS) {
      map.set(
        item.id,
        new GuardedChannel(browserScheduler, {
          onSettle: (gen, reason) => settleItem(item.id, gen, reason),
          onStale: (staleGen, currentGen) =>
            ledger.log({
              example: 'expand',
              side,
              kind: 'stale',
              gen: staleGen,
              text: `[${sideName(side)}] 条目「${item.question.slice(0, 14)}…」的过期完成通知 #${staleGen} 到达（当前 #${currentGen}）：已丢弃，没有改写新的展开状态。`,
            }),
        }),
      );
    }
    channelsRef.current = map;
  }
  const channels = channelsRef.current;

  const refreshMatrix = () => {
    const items = itemsRef.current;
    const moving = FAQ_ITEMS.some((f) => {
      const phase = items[f.id]?.phase;
      return phase === 'opening' || phase === 'closing';
    });
    const openCount = FAQ_ITEMS.filter((f) => items[f.id]?.open).length;
    matrix.set({
      id: cellId,
      ready: !moving,
      target: moving
        ? `过渡中 · 逻辑已按最后操作落定（展开 ${openCount}/${FAQ_ITEMS.length}）`
        : `已展开 ${openCount}/${FAQ_ITEMS.length} 条 · 全部结算 · 可操作`,
    });
  };

  function settleItem(id: string, gen: number, reason: SettleReason) {
    const it = itemsRef.current[id];
    if (!it || it.gen !== gen) return; // 双保险：不是当前代际绝不写状态
    it.phase = it.open ? 'open' : 'closed';
    bump();
    const faq = FAQ_ITEMS.find((f) => f.id === id);
    ledger.log({
      example: 'expand',
      side,
      kind: 'settle',
      ready: true,
      gen,
      text: `[${sideName(side)}] 「${faq?.question.slice(0, 14) ?? id}…」${
        it.open ? '展开' : '收起'
      }落点结算（${reasonLabel(reason)}，代际 #${gen}）· 该条目可继续操作。`,
    });
    refreshMatrix();
  }

  /**
   * 发起一次展开 / 收起请求。逻辑状态立即按本次操作落定（last-wins），
   * 视觉过渡与完成通知走代际守卫。
   */
  const request = (id: string, nextOpen: boolean, origin?: 'pointer' | 'keyboard') => {
    const channel = channels.get(id);
    if (!channel) return;
    const gen = channel.begin();
    const current = itemsRef.current[id] ?? { open: false, phase: 'closed' as ItemPhase, gen: 0 };
    current.open = nextOpen;
    current.phase = nextOpen ? 'opening' : 'closing';
    current.gen = gen;
    itemsRef.current[id] = current;
    bump();
    refreshMatrix();

    const faq = FAQ_ITEMS.find((f) => f.id === id);
    ledger.log({
      example: 'expand',
      side,
      kind: 'action',
      gen,
      text: `[${sideName(side)}] 请求${nextOpen ? '展开' : '收起'}「${
        faq?.question.slice(0, 14) ?? id
      }…」（代际 #${gen}，剖面=${profileRef.current}，时长 ${
        TIMING[profileRef.current].revealMs
      }ms）。`,
    });
    channel.schedule(gen, TIMING[profileRef.current].revealMs);

    // 焦点跟随可操作内容：仅键盘操作时移动，鼠标不抢焦点。
    if (origin === 'keyboard') {
      window.setTimeout(() => {
        if (nextOpen) collapseRefs.current[id]?.focus();
        else triggerRefs.current[id]?.focus();
      }, 0);
    }
  };

  // 本栏剖面在过渡中途切到减少（零时长）：当前条目立即落点。
  useEffect(() => {
    if (profile !== 'reduced') return;
    for (const faq of FAQ_ITEMS) {
      const it = itemsRef.current[faq.id];
      if (it && (it.phase === 'opening' || it.phase === 'closing')) {
        const landed = channels.get(faq.id)?.landCurrent('mode-switch') ?? false;
        if (landed) {
          ledger.log({
            example: 'expand',
            side,
            kind: 'setting',
            text: `[${sideName(side)}] 本栏剖面在「${faq.question.slice(0, 14)}…」过渡中途切为减少动态：进行中的过渡已按当前目标立即落点。`,
          });
        }
      }
    }
  }, [profile, channels, side]);

  useStageHandle(cellId, {
    dispatch: (action) => {
      switch (action.type) {
        case 'toggle': {
          const it = itemsRef.current[action.id];
          request(action.id, !it?.open);
          break;
        }
        case 'set':
          request(action.id, action.open);
          break;
        case 'setAll':
          for (const faq of FAQ_ITEMS) {
            const it = itemsRef.current[faq.id];
            if ((it?.open ?? false) !== action.open) request(faq.id, action.open);
          }
          break;
        case 'race':
          // 同一拍三连：开 → 关 → 开；三个完成通知都会到达，只有最后代际生效。
          request(action.id, true);
          request(action.id, false);
          request(action.id, true);
          break;
      }
    },
    reset: () => {
      for (const channel of channels.values()) channel.invalidate();
      itemsRef.current = initialItems();
      bump();
      setProfileState(side);
      matrix.reset(cellId, '4 条全部收起 · 已就绪');
    },
    setProfile: (p) => setProfileState(p),
  });

  return (
    <StagePane
      id={cellId}
      profile={profile}
      title={side === 'full' ? '普通动效版' : '减少动态版'}
      subtitle={side === 'full' ? '360ms 高度过渡；连点与反向按最后操作落状态' : '高度过渡归零；同一套代际守卫，结果一致'}
      onProfileChange={setProfileState}
    >
      <div
        className="acc-list"
        style={{ ['--reveal-ms' as string]: `${TIMING[profile].revealMs}ms` }}
      >
        {FAQ_ITEMS.map((faq: FaqItem) => {
          const item = itemsRef.current[faq.id];
          const visualOpen = item.phase === 'opening' || item.phase === 'open';
          const triggerId = `acc-trigger-${side}-${faq.id}`;
          const panelId = `acc-panel-${side}-${faq.id}`;
          return (
            <div
              key={faq.id}
              className="acc-item"
              data-acc-item={faq.id}
              data-open={String(visualOpen)}
            >
              <h4 className="acc-heading">
                <button
                  type="button"
                  id={triggerId}
                  className="acc-trigger"
                  aria-expanded={item.open}
                  aria-controls={panelId}
                  data-acc-trigger={faq.id}
                  ref={(el) => {
                    triggerRefs.current[faq.id] = el;
                  }}
                  onClick={(event) =>
                    request(faq.id, !item.open, event.detail === 0 ? 'keyboard' : 'pointer')
                  }
                >
                  <span className="acc-chevron" aria-hidden="true">
                    <ChevronIcon size={16} />
                  </span>
                  <span className="acc-trigger__text">
                    <span className="acc-tag">{faq.tag}</span>
                    <span className="acc-question">{faq.question}</span>
                  </span>
                  <span className={`acc-state ${item.open ? 'is-open' : ''}`}>
                    {item.open ? '已展开' : '已收起'}
                  </span>
                </button>
              </h4>
              <div
                className="acc-panel"
                id={panelId}
                role="region"
                aria-labelledby={triggerId}
                ref={(el) => {
                  if (el) el.inert = item.phase === 'closed';
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && item.open) {
                    event.stopPropagation();
                    request(faq.id, false, 'keyboard');
                  }
                }}
              >
                <div className="acc-panel__inner">
                  <div className="acc-panel__content">
                    {faq.answer.map((paragraph) => (
                      <p key={paragraph}>{paragraph}</p>
                    ))}
                    {faq.bullets && (
                      <ul className="doc-bullets">
                        {faq.bullets.map((bullet) => (
                          <li key={bullet}>{bullet}</li>
                        ))}
                      </ul>
                    )}
                    <div className="acc-panel__footer">
                      <button
                        type="button"
                        className="btn btn--small"
                        data-acc-collapse={faq.id}
                        ref={(el) => {
                          collapseRefs.current[faq.id] = el;
                        }}
                        onClick={(event) =>
                          request(faq.id, false, event.detail === 0 ? 'keyboard' : 'pointer')
                        }
                      >
                        <CloseMark />
                        收起这条
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </StagePane>
  );
}

function CloseMark() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

export function ExpandSection() {
  const meta = EXAMPLE_META.expand;
  return (
    <section className="example-card chrome-anim" id={meta.anchor} aria-labelledby="expand-title">
      <header className="example-card__head">
        <div className="example-card__heading">
          <span className="example-index">{meta.index}</span>
          <div>
            <h2 id="expand-title">{meta.title}</h2>
            <p>{meta.question}</p>
          </div>
        </div>
        <div className="example-card__actions">
          <div className="sync-bar" role="group" aria-label="展开内容两栏同步工具条">
            <button
              type="button"
              className="btn btn--primary"
              data-sync="expand-all-open"
              onClick={() => lab.dispatchPair('expand', { type: 'setAll', open: true })}
            >
              同步全部展开
            </button>
            <button
              type="button"
              className="btn"
              data-sync="expand-all-close"
              onClick={() => lab.dispatchPair('expand', { type: 'setAll', open: false })}
            >
              同步全部收起
            </button>
            <button
              type="button"
              className="btn btn--danger-ghost"
              data-sync="expand-race"
              title="对「快速连点」条目同一拍连切三次（开→关→开）"
              onClick={() => lab.dispatchPair('expand', { type: 'race', id: 'faq-race' })}
            >
              <BoltMark />
              竞态三连
            </button>
          </div>
          <button
            type="button"
            className="btn btn--ghost example-reset"
            data-reset="expand"
            onClick={() => lab.resetExample('expand')}
          >
            <ResetIcon size={14} />
            重置本例
          </button>
        </div>
        <p className="sync-hint">
          {meta.syncHint}；键盘展开后焦点进入「收起这条」，Esc 可直接收起并回焦问题按钮。
        </p>
      </header>
      <div className="compare-grid">
        <ExpandPane side="full" />
        <ExpandPane side="reduced" />
      </div>
    </section>
  );
}

function BoltMark() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M13 2 3 14h7l-1 8 10-12h-7z" />
    </svg>
  );
}
