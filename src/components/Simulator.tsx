import { useState } from 'react';
import type { Audience } from '../types';
import { useStore } from '../store';
import { resolveSpeech, sourceBadge } from '../lib/resolve';
import { Badge } from './Badge';
import { Modal } from './Modal';

interface SimulatorProps {
  startStopId?: string;
  initialRouteId?: string;
  onClose: () => void;
}

const AUDIENCE_LABEL: Record<Audience, string> = {
  normal: '普通版',
  child: '儿童版',
};

export function Simulator({ startStopId, initialRouteId, onClose }: SimulatorProps) {
  const { state } = useStore();

  // 从某个停靠点 / 某条线路进入时，默认落到对应线路
  const initial = useState(() => {
    const code = startStopId
      ? state.stops.find((s) => s.id === startStopId)?.code
      : undefined;
    const route =
      (code && state.routes.find((r) => r.stopCodes.includes(code))) ||
      state.routes.find((r) => r.id === initialRouteId) ||
      state.routes[0];
    const idx = route && code ? Math.max(route.stopCodes.indexOf(code), 0) : 0;
    return { routeId: route?.id ?? '', index: idx };
  })[0];

  const [routeId, setRouteId] = useState(initial.routeId);
  const [audience, setAudience] = useState<Audience>('normal');
  const [index, setIndex] = useState(initial.index);
  const route = state.routes.find((r) => r.id === routeId);

  if (!route) {
    return (
      <Modal title="模拟翻阅" onClose={onClose}>
        <p className="muted">暂无可模拟的线路。</p>
      </Modal>
    );
  }

  const code = route.stopCodes[index];
  const stop = state.stops.find((s) => s.code === code);
  const resolved = stop
    ? resolveSpeech(stop, route, audience, state.settings)
    : null;
  const badge = resolved ? sourceBadge(resolved) : null;

  const reason =
    index === initial.index
      ? '起点：从这里开始模拟翻阅'
      : `顺序跳转：沿「${route.name}」由第 ${index} 站前进到第 ${index + 1} 站`;

  const go = (delta: number) => {
    setIndex((i) => Math.min(route.stopCodes.length - 1, Math.max(0, i + delta)));
  };

  return (
    <Modal title="模拟一路翻阅" onClose={onClose} wide>
      <div className="sim-controls">
        <label>
          线路
          <select value={routeId} onChange={(e) => { setRouteId(e.target.value); setIndex(0); }}>
            {state.routes.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
        </label>
        <div className="audience-switch">
          {(['normal', 'child'] as Audience[]).map((a) => (
            <button
              key={a}
              className={`seg${audience === a ? ' seg--active' : ''}`}
              onClick={() => setAudience(a)}
            >
              {AUDIENCE_LABEL[a]}
            </button>
          ))}
        </div>
        <span className="muted">
          第 {index + 1} / {route.stopCodes.length} 站
        </span>
      </div>

      <div className="sim-progress">
        {route.stopCodes.map((c, i) => (
          <button
            key={`${c}-${i}`}
            className={`sim-dot${i === index ? ' sim-dot--active' : ''}${
              !state.stops.some((s) => s.code === c) ? ' sim-dot--broken' : ''
            }`}
            title={c}
            onClick={() => setIndex(i)}
          >
            {i + 1}
          </button>
        ))}
      </div>

      {route.stopCodes.length === 0 ? (
        <div className="card sim-card">
          <p className="muted">该线路还没有安排任何停靠点，请先在「调整线路顺序」中添加。</p>
        </div>
      ) : (
        <div className="card sim-card">
          <div className="sim-reason">
            <Badge tone="neutral">跳转原因</Badge>
            <span>{reason}</span>
          </div>

          {!stop ? (
            <div className="sim-broken">
              <Badge tone="danger">断链</Badge>
              <p>
                编号 <strong>{code}</strong> 指向不存在的停靠点，请在「调整线路顺序」中修复后再模拟。
              </p>
            </div>
          ) : (
            <>
              <h3 className="sim-stop-head">
                <span className="sim-code">{stop.code}</span>
                {stop.title}
              </h3>
              <div className="resolved-card__head">
                <Badge tone={badge!.tone}>{badge!.label}</Badge>
              </div>
              <p className="resolved-card__text sim-speech">
                {resolved!.text || '（暂无内容）'}
              </p>
            </>
          )}
        </div>
      )}

      <div className="form-actions">
        <button className="btn" disabled={index === 0} onClick={() => go(-1)}>
          ← 上一站
        </button>
        <button
          className="btn"
          disabled={index >= route.stopCodes.length - 1}
          onClick={() => go(1)}
        >
          下一站 →
        </button>
        {index >= route.stopCodes.length - 1 && (
          <span className="muted">已到线路终点</span>
        )}
      </div>
    </Modal>
  );
}
