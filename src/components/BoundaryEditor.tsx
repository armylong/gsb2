/**
 * 边界工作台：把两期/共用三份配置摆在一起，改任一格就重算所有图和图例。
 * 手工输入始终保留草稿，输错不清空、不覆盖上一份可用边界。
 */

import { fmtEdge, MAX_BINS, type BinMethod } from '../lib/scales.ts';
import { MONTH_LABEL, type MonthId } from '../lib/model.ts';
import {
  configOf,
  resolveBucket,
  valuesFor,
  type Action,
  type AppState,
  type BucketConfig,
  type BucketKey,
} from '../lib/state.ts';

const METHOD_LABEL: Record<BinMethod, string> = {
  equal: '等宽',
  quantile: '按数量',
  manual: '手工',
};

function keyLabel(key: BucketKey): string {
  if (key === 'shared') return '两期共用';
  return MONTH_LABEL[key as MonthId];
}

function keyNote(state: AppState, key: BucketKey, cfg: BucketConfig): string {
  const values = valuesFor(state, key);
  if (cfg.method === 'manual') {
    return `${values.length} 个有数据的读数参与判定`;
  }
  return `${values.length} 个有数据的读数 · ${cfg.requested} 段请求`;
}

function actualText(bucket: ReturnType<typeof resolveBucket>): string {
  if (!bucket.scale) return '无可用色阶';
  const bins = bucket.scale.bins;
  if (bucket.scale.method === 'manual') return `实际 ${bins.length} 段`;
  if (bins.length < bucket.config.requested) {
    return `请求 ${bucket.config.requested} 段，实际 ${bins.length} 段`;
  }
  return `实际 ${bins.length} 段`;
}

function ConfigBlock({
  state,
  bucketKey,
  dispatch,
  disabled,
}: {
  state: AppState;
  bucketKey: BucketKey;
  dispatch: (a: Action) => void;
  disabled?: boolean;
}) {
  const cfg = configOf(state, bucketKey);
  const bucket = resolveBucket(state, bucketKey);
  return (
    <div className="config-block" aria-label={`${keyLabel(bucketKey)}分段配置`}>
      <div className="config-head">
        <span className="config-name">{keyLabel(bucketKey)}</span>
        <span className="note">{keyNote(state, bucketKey, cfg)}</span>
      </div>
      <div className="settings-row">
        <div className="seg small" role="group" aria-label={`${keyLabel(bucketKey)}分段方式`}>
          {(['equal', 'quantile', 'manual'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={cfg.method === m}
              disabled={disabled}
              onClick={() => dispatch({ type: 'set-method', key: bucketKey, method: m })}
            >
              {METHOD_LABEL[m]}
            </button>
          ))}
        </div>
      </div>

      {cfg.method !== 'manual' ? (
        <div className="settings-row">
          <span className="label">段数</span>
          <div className="seg small" role="group" aria-label={`${keyLabel(bucketKey)}请求段数`}>
            {Array.from({ length: MAX_BINS }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={cfg.requested === n}
                disabled={disabled}
                onClick={() => dispatch({ type: 'set-requested', key: bucketKey, requested: n })}
              >
                {n}
              </button>
            ))}
          </div>
          <span className={`note ${bucket.scale && bucket.scale.bins.length < cfg.requested ? 'strong' : ''}`}>
            {actualText(bucket)}
          </span>
        </div>
      ) : null}

      <div className="settings-row">
        <span className="label">边界</span>
        <input
          type="text"
          className={`manual ${bucket.error ? 'invalid' : ''}`}
          value={cfg.manualDraft}
          spellCheck={false}
          aria-label={`${keyLabel(bucketKey)}手工边界，逗号分隔`}
          aria-invalid={Boolean(bucket.error)}
          onChange={(e) => dispatch({ type: 'set-manual-draft', key: bucketKey, text: e.target.value })}
          onBlur={() => dispatch({ type: 'commit-manual', key: bucketKey })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') dispatch({ type: 'commit-manual', key: bucketKey });
          }}
        />
      </div>

      {bucket.error ? (
        <div className="status error">
          {bucket.error}
          {bucket.usingLastGood ? ' — 两张图与图例继续使用上一份可用色阶。' : ' — 当前没有可用的旧色阶，图例留空。'}
        </div>
      ) : null}

      {cfg.method === 'manual' ? (
        <div className="band-actions">
          <button className="btn" type="button" onClick={() => dispatch({ type: 'seed-manual', key: bucketKey })}>
            按数据重铺
          </button>
          <button
            className="btn"
            type="button"
            disabled={!cfg.manualCommitted || cfg.manualCommitted === cfg.manualDraft}
            onClick={() => dispatch({ type: 'revert-manual', key: bucketKey })}
          >
            回到上次可用
          </button>
          {cfg.manualCommitted ? (
            <span className="note mono">上次可用：{cfg.manualCommitted}</span>
          ) : null}
        </div>
      ) : null}

      {bucket.scale ? (
        <div className="boundary-chips" aria-label="实际边界值">
          {bucket.scale.bins.map((b, i) => (
            <span className="boundary-chip" key={i}>
              B{i + 1} {fmtEdge(b.lo)}
              {b.hiInc ? ` ≤ 值 ≤ ${fmtEdge(b.hi)}` : ` ≤ 值 < ${fmtEdge(b.hi)}`}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function BoundaryEditor({ state, dispatch }: { state: AppState; dispatch: (a: Action) => void }) {
  const shared = state.link === 'shared';
  return (
    <section className="section" aria-labelledby="boundary-heading">
      <h2 id="boundary-heading">分段工作台</h2>
      <p className="lede">
        三份配置始终并存：两期各自的那份不会被共用模式或换口径清掉。手工边界输错时，图上继续显示上一份可用
        分段；改对后立即恢复。切换下方开关只影响「哪两份参与当前显示」。
      </p>
      <div className={`config-grid ${shared ? 'is-shared' : ''}`}>
        <ConfigBlock state={state} bucketKey="mar" dispatch={dispatch} disabled={shared} />
        <ConfigBlock state={state} bucketKey="apr" dispatch={dispatch} disabled={shared} />
        <ConfigBlock state={state} bucketKey="shared" dispatch={dispatch} disabled={!shared} />
      </div>
      {shared ? (
        <div className="note" style={{ marginTop: 10 }}>
          当前为共用模式：屏幕上生效的是「两期共用」这份配置；两期各自的配置保留着，切回「两期各自定界」即可恢复。
        </div>
      ) : (
        <div className="note" style={{ marginTop: 10 }}>
          当前为各自定界：两张图各用各的边界。「两期共用」那份配置仍可在这里预先调好，切到共用模式即生效。
        </div>
      )}
    </section>
  );
}

export type { BucketKey };
