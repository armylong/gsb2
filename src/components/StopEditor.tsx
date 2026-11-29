import { useEffect, useMemo, useState } from 'react';
import type { Audience, Stop } from '../types';
import { useStore, type EditSpeechInput } from '../store';
import { resolveSpeech, sourceBadge, routesContainingCode } from '../lib/resolve';
import { diffChars, textChanged } from '../lib/diff';
import { formatTime } from '../lib/format';
import { Badge } from './Badge';
import { DiffView } from './DiffView';
import { Modal } from './Modal';

interface StopEditorProps {
  stopId: string;
  initialRouteId: string | null;
  onClose: () => void;
  onSimulate: (stopId: string) => void;
}

const AUDIENCE_LABEL: Record<Audience, string> = {
  normal: '普通版',
  child: '儿童版',
};

export function StopEditor({ stopId, initialRouteId, onClose, onSimulate }: StopEditorProps) {
  const { state } = useStore();
  const stop = state.stops.find((s) => s.id === stopId);

  // 该停靠点出现在哪些线路（公共点可在两条线上看）
  const containingRoutes = useMemo(
    () => (stop ? routesContainingCode(state.routes, stop.code) : []),
    [state.routes, stop],
  );

  const [routeId, setRouteId] = useState<string | null>(
    initialRouteId && containingRoutes.some((r) => r.id === initialRouteId)
      ? initialRouteId
      : containingRoutes[0]?.id ?? null,
  );
  const [audience, setAudience] = useState<Audience>('normal');

  useEffect(() => {
    if (routeId && !containingRoutes.some((r) => r.id === routeId)) {
      setRouteId(containingRoutes[0]?.id ?? null);
    }
  }, [containingRoutes, routeId]);

  if (!stop) {
    return (
      <Modal title="停靠点不存在" onClose={onClose}>
        <p>该停靠点可能已被导入的草稿覆盖。</p>
      </Modal>
    );
  }

  const route = routeId ? state.routes.find((r) => r.id === routeId) ?? null : null;

  return (
    <Modal title={`停靠点 ${stop.code} · ${stop.title}`} onClose={onClose} wide>
      <div className="editor-meta">
        <div className="editor-meta__routes">
          <span className="muted">出现在线路：</span>
          {containingRoutes.length === 0 && <Badge tone="danger">未加入任何线路</Badge>}
          {containingRoutes.map((r) => (
            <Badge key={r.id} tone="neutral">
              {r.name}
            </Badge>
          ))}
          {state.stops.length > 0 && (
            <button className="btn btn--small" onClick={() => onSimulate(stop.id)}>
              从此站开始模拟翻阅 →
            </button>
          )}
        </div>
      </div>

      {/* 线路视角切换：切到另一条线路仍能看到独有差异 */}
      <div className="route-tabs" role="tablist">
        {containingRoutes.map((r) => (
          <button
            key={r.id}
            role="tab"
            className={`route-tab${r.id === routeId ? ' route-tab--active' : ''}`}
            onClick={() => setRouteId(r.id)}
          >
            {r.name}
            {r.overrides.some((o) => o.stopId === stop.id) && (
              <span className="route-tab__dot" title="该线路有独有版本" />
            )}
          </button>
        ))}
      </div>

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

      {route ? (
        <RouteView
          key={`${route.id}-${audience}`}
          stop={stop}
          routeId={route.id}
          audience={audience}
        />
      ) : (
        <div className="card">
          <p className="muted">该停靠点尚未加入任何线路，只能编辑公共讲词。</p>
          <PublicSpeechEditor stop={stop} audience={audience} />
        </div>
      )}
    </Modal>
  );
}

/** 某条线路视角下的解析结果 + 编辑表单 */
function RouteView({
  stop,
  routeId,
  audience,
}: {
  stop: Stop;
  routeId: string;
  audience: Audience;
}) {
  const { state, dispatch } = useStore();
  const route = state.routes.find((r) => r.id === routeId)!;
  const override = route.overrides.find((o) => o.stopId === stop.id);
  const hasRouteVersion = !!(
    audience === 'child' ? override?.speech.child : override?.speech.normal
  );
  const resolved = resolveSpeech(stop, route, audience, state.settings);
  const badge = sourceBadge(resolved);

  const initialText =
    audience === 'child'
      ? override?.speech.child?.text ?? ''
      : override?.speech.normal?.text ?? '';

  const [scope, setScope] = useState<'route' | 'public'>(
    hasRouteVersion ? 'route' : 'public',
  );
  const [text, setText] = useState(initialText);
  const [preview, setPreview] = useState(false);

  const baseForDiff = scope === 'route' ? stop.speech[audience]?.text ?? '' : initialText;
  const dirty = textChanged(scope === 'route' ? initialText : stop.speech[audience]?.text, text);
  const ops = useMemo(() => diffChars(baseForDiff, text), [baseForDiff, text]);

  const affectedRoutes = routesContainingCode(state.routes, stop.code);

  const save = () => {
    if (!dirty) return;
    const prevText =
      scope === 'route'
        ? initialText || null
        : stop.speech[audience]?.text ?? null;
    const input: EditSpeechInput = {
      stopId: stop.id,
      routeId: scope === 'route' ? routeId : null,
      audience,
      text,
      scope,
    };
    dispatch({ type: 'edit', input, prevText });
    setPreview(false);
  };

  const restore = () => {
    dispatch({
      type: 'restore',
      input: { stopId: stop.id, routeId, audience },
      prevText: initialText || null,
    });
    // 回到公共底稿，使表单与实际显示一致且处于未修改状态
    setText(stop.speech[audience]?.text ?? '');
    setScope('public');
  };

  return (
    <div className="stack">
      <div className="card resolved-card">
        <div className="resolved-card__head">
          <span className="muted">本机实际显示</span>
          <Badge tone={badge.tone}>{badge.label}</Badge>
          {resolved.updatedAt && (
            <span className="muted">更新于 {formatTime(resolved.updatedAt)}</span>
          )}
        </div>
        <p className="resolved-card__text">{resolved.text || '（暂无内容）'}</p>
      </div>

      <div className="card">
        <div className="form-row">
          <span className="muted">编辑作用域</span>
          <div className="scope-switch">
            <label className={scope === 'route' ? 'radio-pill radio-pill--on' : 'radio-pill'}>
              <input
                type="radio"
                name="scope"
                checked={scope === 'route'}
                onChange={() => {
                  setScope('route');
                  setText(initialText);
                }}
              />
              只改当前线路（{route.name}独有）
            </label>
            <label className={scope === 'public' ? 'radio-pill radio-pill--on' : 'radio-pill'}>
              <input
                type="radio"
                name="scope"
                checked={scope === 'public'}
                onChange={() => {
                  setScope('public');
                  setText(stop.speech[audience]?.text ?? '');
                }}
              />
              公共更新（影响所有引用线路）
            </label>
          </div>
        </div>

        <textarea
          className="editor-textarea"
          rows={6}
          value={text}
          placeholder={`在此撰写${AUDIENCE_LABEL[audience]}讲词…`}
          onChange={(e) => setText(e.target.value)}
        />

        <div className="form-actions">
          <button className="btn" onClick={save} disabled={!dirty}>
            保存到{scope === 'route' ? '本线路' : '公共讲词'}
          </button>
          <button className="btn btn--ghost" onClick={() => setPreview((v) => !v)}>
            {preview ? '收起预览' : '预览本次修改'}
          </button>
          {hasRouteVersion && scope === 'route' && (
            <button className="btn btn--danger" onClick={restore}>
              恢复公共内容（独立版本留痕）
            </button>
          )}
        </div>

        {preview && (
          <div className="preview-box">
            <h4>修改预览（与{scope === 'route' ? '公共版本' : '当前线路独有版本'}对比）</h4>
            <DiffView ops={ops} />
            <h4>影响范围</h4>
            {scope === 'public' ? (
              <ul className="impact-list">
                <li>
                  公共讲词改动将同时影响：
                  {affectedRoutes.map((r) => (
                    <Badge key={r.id} tone="public">
                      {r.name}
                    </Badge>
                  ))}
                  {affectedRoutes.length === 0 && <span className="muted">（该站未加入任何线路，暂不影响展示）</span>}
                </li>
                {affectedRoutes.some((r) =>
                  r.overrides.some((o) => o.stopId === stop.id && o.speech[audience]),
                ) && (
                  <li className="impact-warn">
                    注意：存在线路独有版本的线路不会被公共更新覆盖，需在对应线路视角单独恢复。
                  </li>
                )}
              </ul>
            ) : (
              <ul className="impact-list">
                <li>
                  仅影响 <Badge tone="route">{route.name}</Badge>，另一条线路仍读公共讲词。
                </li>
              </ul>
            )}
          </div>
        )}
      </div>

      <PublicSpeechEditor stop={stop} audience={audience} />
    </div>
  );
}

/** 公共层讲词现状（只读对照 + 快速进入公共编辑） */
function PublicSpeechEditor({ stop, audience }: { stop: Stop; audience: Audience }) {
  const publicVersion = stop.speech[audience];
  return (
    <div className="card public-card">
      <div className="resolved-card__head">
        <span className="muted">公共{AUDIENCE_LABEL[audience]}底稿</span>
        <Badge tone="public">公共讲词</Badge>
        <span className="muted">{formatTime(publicVersion?.updatedAt ?? null)}</span>
      </div>
      <p className="resolved-card__text">{publicVersion?.text || '（公共底稿缺失）'}</p>
    </div>
  );
}
