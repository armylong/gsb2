import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  PROFILE_LABEL,
  TIMING,
  type StageSide,
} from '../engine/timing';
import { GenerationGate } from '../engine/gate';
import { VIEWS } from './content';
import type { ViewsAction } from './actions';
import { stageId, useRigProfile } from '../state/registry';
import { useRegisteredStage } from '../state/useRegisteredStage';
import { useLogger, useStageBridge } from '../state/hooks';
import { StageFrame } from '../components/StageFrame';
import { Icon } from '../components/Icon';

const TAB_ICONS = { grid: 'grid', chart: 'chart', sliders: 'sliders' } as const;

export function ViewsStage({ side }: { side: StageSide }) {
  const example = 'views' as const;
  const id = stageId(example, side);
  const motion = useRigProfile(example, side);
  const log = useLogger(example, side);
  const bridge = useStageBridge(id);

  const gateRef = useRef<GenerationGate | null>(null);
  if (gateRef.current === null) gateRef.current = new GenerationGate();

  const [index, setIndex] = useState(0);
  const [animKey, setAnimKey] = useState(0);
  const indexRef = useRef(0);
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const runTo = useCallback(
    (next: number, opts: { replay?: boolean; source?: string } = {}) => {
      const total = VIEWS.length;
      const target = ((next % total) + total) % total;
      const targetView = VIEWS[target]!;
      if (!opts.replay && target === indexRef.current) {
        log('intent', `${opts.source ?? '操作'}：当前已是「${targetView.label}」，结果不变`);
        return;
      }

      const token = gateRef.current!.begin('view');
      indexRef.current = target;
      setIndex(target);
      setAnimKey((k) => k + 1);

      const profile = motionRef.current;
      const ms = TIMING[profile].viewEnterMs;
      const verb = opts.replay ? '重播' : '切换到';

      bridge.update({
        busy: true,
        phase: `${opts.replay ? '重播过渡' : '切换中'} → ${targetView.label}`,
        landing: `视图：${targetView.label}`,
        token,
      });
      log('intent', `${opts.source ?? '操作'} → ${verb}「${targetView.label}」 · 代际令牌 #${token}`, {
        token,
      });
      log('start', `进场过渡 · ${PROFILE_LABEL[profile]} · 配置时长 ${ms}ms`, { token, ms });

      gateRef.current!.notifyAfter('view', ms, {
        token,
        onSettle: (settledToken) => {
          bridge.update({
            busy: false,
            phase: '就绪',
            landing: `视图：${targetView.label}`,
            token: settledToken,
          });
          log(
            'settle',
            `落点确定为「${targetView.label}」 · 令牌 #${settledToken} · 过渡 ${ms}ms · 现在可以继续操作`,
            { token: settledToken, ms, ready: true },
          );
        },
        onStale: (staleToken, currentToken) => {
          log('stale', `丢弃过时的视图完成通知 #${staleToken}（当前令牌 #${currentToken}），当前视图保持「${VIEWS[indexRef.current]!.label}」`, {
            token: staleToken,
          });
        },
      });
    },
    [bridge, log],
  );

  const reset = useCallback(() => {
    gateRef.current!.invalidateAll();
    indexRef.current = 0;
    setIndex(0);
    setAnimKey((k) => k + 1);
    bridge.update({ busy: false, phase: '就绪', landing: '初始状态：概览', token: 0 });
    log('reset', '恢复初始视图「概览」，并作废所有未触发的视图过渡通知');
  }, [bridge, log]);

  useRegisteredStage(id, {
    dispatch: (action: ViewsAction) => {
      switch (action.type) {
        case 'select':
          runTo(action.index, { source: action.source ?? '同步工具条' });
          break;
        case 'next':
          runTo(indexRef.current + 1, { source: action.source ?? '下一个视图' });
          break;
        case 'prev':
          runTo(indexRef.current - 1, { source: action.source ?? '上一个视图' });
          break;
        case 'replay':
          runTo(indexRef.current, { replay: true, source: action.source ?? '重播' });
          break;
        case 'reset':
          reset();
          break;
      }
    },
    reset,
    getStatus: bridge.getStatus,
  });

  // 列剖面被中途切换时留一条记录；CSS 变量会让进行中的进场动画即时回到终态
  const firstProfile = useRef(true);
  useEffect(() => {
    if (firstProfile.current) {
      firstProfile.current = false;
      return;
    }
    log('mode', `本栏剖面切换为「${PROFILE_LABEL[motion]}」：当前视图已在目标上，后续切换按新剖面执行`);
  }, [motion, log]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = index;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (current + 1) % VIEWS.length;
    else if (event.key === 'ArrowLeft') next = (current - 1 + VIEWS.length) % VIEWS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = VIEWS.length - 1;
    if (next === null) return;
    event.preventDefault();
    runTo(next, { source: '键盘方向键 / Home / End' });
    tabRefs.current[next]?.focus();
  };

  const view = VIEWS[index]!;
  const viewMs = TIMING[motion].viewEnterMs;

  return (
    <StageFrame
      example={example}
      side={side}
      profile={motion}
      status={bridge.status}
      onReset={reset}
      resultLine={`${index + 1}/${VIEWS.length}`}
    >
      <div
        className="tabs"
        role="tablist"
        aria-label={`${PROFILE_LABEL[motion]}视图切换`}
        onKeyDown={onTabKeyDown}
      >
        {VIEWS.map((item, i) => (
          <button
            key={item.id}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${item.id}`}
            aria-selected={index === i}
            aria-controls={`${id}-panel-${item.id}`}
            tabIndex={index === i ? 0 : -1}
            className="tab"
            onClick={() => runTo(i, { source: '标签点击' })}
          >
            <Icon name={TAB_ICONS[item.icon]} size={15} />
            {item.label}
          </button>
        ))}
      </div>

      <div
        key={`panel-${animKey}`}
        role="tabpanel"
        id={`${id}-panel-${view.id}`}
        aria-labelledby={`${id}-tab-${view.id}`}
        tabIndex={-1}
        className={`view-panel ${viewMs === 0 ? 'view-panel--instant' : ''}`}
        style={{ ['--view-ms' as string]: `${viewMs}ms` }}
      >
        <h3>{view.heading}</h3>
        <p className="view-lead">{view.lead}</p>

        <div className="stat-grid">
          {view.stats.map((stat) => (
            <div className="stat-card" key={stat.label}>
              <div className="stat-card__value">{stat.value}</div>
              <div className="stat-card__label">{stat.label}</div>
              <div className="stat-card__hint">{stat.hint}</div>
            </div>
          ))}
        </div>

        <table className="compare-table">
          <thead>
            <tr>
              <th scope="col">核对项</th>
              <th scope="col">普通动效</th>
              <th scope="col">减少动态</th>
              <th scope="col">结果</th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((row) => (
              <tr key={row.metric}>
                <td>{row.metric}</td>
                <td>{row.full}</td>
                <td>{row.reduced}</td>
                <td className="parity">
                  <Icon name="check" size={12} /> {row.parity}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <ul className="check-list">
          {view.checklist.map((item) => (
            <li key={item}>
              <span className="check-icon">
                <Icon name="check" size={11} />
              </span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    </StageFrame>
  );
}
