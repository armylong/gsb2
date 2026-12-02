import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { PROFILE_LABEL, TIMING, type StageSide } from '../engine/timing';
import { GenerationGate } from '../engine/gate';
import { EXPAND_ITEMS } from './content';
import type { ExpandAction } from './actions';
import { stageId, useRigProfile } from '../state/registry';
import { useRegisteredStage } from '../state/useRegisteredStage';
import { useLogger, useStageBridge } from '../state/hooks';
import { StageFrame } from '../components/StageFrame';
import { Icon } from '../components/Icon';

type OpenMap = Record<string, boolean>;
type AnimMap = Record<string, boolean>;

const ALL_CLOSED: OpenMap = Object.fromEntries(EXPAND_ITEMS.map((item) => [item.id, false]));

export function ExpandStage({ side }: { side: StageSide }) {
  const example = 'expand' as const;
  const id = stageId(example, side);
  const motion = useRigProfile(example, side);
  const log = useLogger(example, side);
  const bridge = useStageBridge(id);

  const gateRef = useRef<GenerationGate | null>(null);
  if (gateRef.current === null) gateRef.current = new GenerationGate();

  const [openMap, setOpenMap] = useState<OpenMap>(ALL_CLOSED);
  const [animMap, setAnimMap] = useState<AnimMap>({});
  const openRef = useRef<OpenMap>(ALL_CLOSED);
  const animRef = useRef<AnimMap>({});
  const motionRef = useRef(motion);
  motionRef.current = motion;

  const triggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const panelRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const openCount = useCallback(
    (map: OpenMap) => EXPAND_ITEMS.filter((item) => map[item.id]).length,
    [],
  );

  const refreshStatus = useCallback(
    (token: number) => {
      const anyBusy = Object.values(animRef.current).some(Boolean);
      const count = openCount(openRef.current);
      bridge.update({
        busy: anyBusy,
        phase: anyBusy ? '高度过渡进行中' : '就绪',
        landing: `展开 ${count}/${EXPAND_ITEMS.length} 条`,
        token,
      });
    },
    [bridge, openCount],
  );

  const setItem = useCallback(
    (itemId: string, target: boolean, source: string, focusPanel = false) => {
      const item = EXPAND_ITEMS.find((candidate) => candidate.id === itemId);
      if (!item) return;

      const token = gateRef.current!.begin(itemId);
      openRef.current = { ...openRef.current, [itemId]: target };
      setOpenMap(openRef.current);
      animRef.current = { ...animRef.current, [itemId]: true };
      setAnimMap(animRef.current);

      const ms = TIMING[motionRef.current].revealMs;
      const count = openCount(openRef.current);
      bridge.update({
        busy: true,
        phase: `${target ? '展开' : '收起'}中 · ${item.title.slice(0, 14)}…`,
        landing: `展开 ${count}/${EXPAND_ITEMS.length} 条`,
        token,
      });

      log(
        'intent',
        `${source} → 「${item.title}」${target ? '展开' : '收起'} · 条目通道令牌 #${token}`,
        { token },
      );
      log('start', `高度过渡 · ${PROFILE_LABEL[motionRef.current]} · 时长 ${ms}ms`, { token, ms });

      // 键盘触发展开时，焦点跟着进入展开区域标题
      if (focusPanel && target) {
        // 等一帧让区域进入可聚焦状态
        requestAnimationFrame(() => panelRefs.current[itemId]?.focus());
      }

      gateRef.current!.notifyAfter(itemId, ms, {
        token,
        onSettle: (settledToken) => {
          animRef.current = { ...animRef.current, [itemId]: false };
          setAnimMap(animRef.current);
          refreshStatus(settledToken);
          log(
            'settle',
            `条目落点确定为「${target ? '展开' : '收起'}」 · 令牌 #${settledToken} · 过渡 ${ms}ms · 现在可以继续操作`,
            { token: settledToken, ms, ready: true },
          );
        },
        onStale: (staleToken, currentToken) => {
          // 关键守卫：过时完成通知只记录，绝不写入 open 状态
          log(
            'stale',
            `丢弃「${item.title}」的过时完成通知 #${staleToken}（当前 #${currentToken}）；条目保持最后操作落点「${
              openRef.current[itemId] ? '展开' : '收起'
            }」，新展开内容不会被收回`,
            { token: staleToken },
          );
        },
      });
    },
    [bridge, log, openCount, refreshStatus],
  );

  const toggle = useCallback(
    (itemId: string, source: string, fromKeyboard: boolean) => {
      const target = !openRef.current[itemId];
      setItem(itemId, target, source, fromKeyboard);
    },
    [setItem],
  );

  const reset = useCallback(() => {
    gateRef.current!.invalidateAll();
    openRef.current = ALL_CLOSED;
    animRef.current = {};
    setOpenMap(ALL_CLOSED);
    setAnimMap({});
    bridge.update({ busy: false, phase: '就绪', landing: '初始状态：全部收起', token: 0 });
    log('reset', '恢复初始状态：全部条目收起；取消所有未触发的高度过渡完成通知');
  }, [bridge, log]);

  useRegisteredStage(id, {
    dispatch: (action: ExpandAction) => {
      switch (action.type) {
        case 'toggle':
          toggle(action.id, action.source ?? '同步工具条', false);
          break;
        case 'set':
          setItem(action.id, action.open, action.source ?? '同步工具条');
          break;
        case 'expandAll':
          EXPAND_ITEMS.forEach((item) => {
            if (!openRef.current[item.id]) setItem(item.id, true, action.source ?? '全部展开');
          });
          break;
        case 'collapseAll':
          EXPAND_ITEMS.forEach((item) => {
            if (openRef.current[item.id]) setItem(item.id, false, action.source ?? '全部收起');
          });
          break;
        case 'reset':
          reset();
          break;
      }
    },
    reset,
    getStatus: bridge.getStatus,
  });

  const firstProfile = useRef(true);
  useEffect(() => {
    if (firstProfile.current) {
      firstProfile.current = false;
      return;
    }
    log(
      'mode',
      `本栏剖面切换为「${PROFILE_LABEL[motion]}」：进行中的高度过渡按最后目标即时落点，之后的操作按新剖面执行`,
    );
  }, [motion, log]);

  const onTriggerClick = (itemId: string, event: MouseEvent<HTMLButtonElement>) => {
    // 键盘触发的 click 其 detail 为 0；鼠标点击 detail >= 1
    const fromKeyboard = event.detail === 0;
    toggle(itemId, fromKeyboard ? '键盘激活' : '鼠标点击', fromKeyboard);
  };

  const onInnerClose = (itemId: string) => {
    setItem(itemId, false, '展开区内「收起这一条」按钮');
    // 内容即将收起，把焦点交还该条目的触发按钮
    requestAnimationFrame(() => triggerRefs.current[itemId]?.focus());
  };

  const revealMs = TIMING[motion].revealMs;

  return (
    <StageFrame
      example={example}
      side={side}
      profile={motion}
      status={bridge.status}
      onReset={reset}
      resultLine={`${openCount(openMap)}/${EXPAND_ITEMS.length} 展开`}
    >
      <div className="acc-list">
        {EXPAND_ITEMS.map((item) => {
          const open = Boolean(openMap[item.id]);
          const animating = Boolean(animMap[item.id]);
          const triggerId = `${id}-trigger-${item.id}`;
          const panelId = `${id}-panel-${item.id}`;
          return (
            <div className="acc-item" key={item.id} data-open={open}>
              <h3 className="acc-item__heading">
                <button
                  type="button"
                  className="acc-trigger"
                  id={triggerId}
                  ref={(el) => {
                    triggerRefs.current[item.id] = el;
                  }}
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={(event) => onTriggerClick(item.id, event)}
                >
                  <span className="acc-trigger__title">{item.title}</span>
                  <span className="acc-trigger__tag">{item.tag}</span>
                  <Icon name="chevron" size={17} className="acc-chevron" />
                </button>
              </h3>

              <div
                className="reveal-grid"
                data-open={open}
                style={{ ['--reveal-ms' as string]: `${revealMs}ms` }}
                aria-hidden={false}
              >
                <div className="reveal-inner">
                  <div
                    className="acc-panel"
                    id={panelId}
                    role="region"
                    aria-labelledby={triggerId}
                    tabIndex={-1}
                    ref={(el) => {
                      panelRefs.current[item.id] = el;
                    }}
                  >
                    {item.paragraphs.map((paragraph, i) => (
                      <p key={i}>{paragraph}</p>
                    ))}
                    <ul className="acc-points">
                      {item.points.map((point) => (
                        <li key={point}>{point}</li>
                      ))}
                    </ul>
                    <div className="acc-panel__meta">
                      {item.meta}
                      {animating ? ' · 过渡中…' : open ? ' · 已落定' : ''}
                    </div>
                    <div className="acc-panel__actions">
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost"
                        onClick={() => onInnerClose(item.id)}
                      >
                        <Icon name="close" size={13} />
                        收起这一条
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </StageFrame>
  );
}
