/**
 * 分段编辑：每张图下方一块，三/四月各自定界时互不影响；
 * 共用模式下两处编辑同一份配置，改哪儿都一样。
 */

import type { MonthId } from '../lib/model.ts';
import { fmtEdge, MAX_BINS, type BinMethod } from '../lib/scales.ts';
import type { Action, AppState, ResolvedBucket } from '../lib/state.ts';

const METHOD_LABEL: Record<BinMethod, string> = {
  equal: '等宽区间',
  quantile: '按区块数量',
  manual: '手工定界',
};

function actualCount(bucket: ResolvedBucket): string {
  const scale = bucket.scale;
  if (!scale) return '没有可着色数据';
  if (bucket.config.method !== 'manual' && scale.bins.length < bucket.config.requested) {
    return `请求 ${bucket.config.requested} 段，实际 ${scale.bins.length} 段`;
  }
  return `实际 ${scale.bins.length} 段`;
}

export function SettingsPanel({
  state,
  month,
  bucket,
  onDispatch,
}: {
  state: AppState;
  month: MonthId;
  bucket: ResolvedBucket;
  onDispatch: (action: Action) => void;
}) {
  const key = bucket.key === 'shared' ? 'shared' : month;
  const cfg = bucket.config;
  const scale = bucket.scale;

  return (
    <div className="settings">
      <div className="settings-row">
        <span className="label">分段方式</span>
        <div className="seg small" role="group" aria-label="分段方式">
          {(['equal', 'quantile', 'manual'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={cfg.method === m}
              onClick={() => onDispatch({ type: 'set-method', key, method: m })}
            >
              {METHOD_LABEL[m]}
            </button>
          ))}
        </div>
        <span className="note">{actualCount(bucket)}</span>
      </div>

      {cfg.method !== 'manual' ? (
        <div className="settings-row">
          <span className="label">区间数</span>
          <div className="seg small" role="group" aria-label="请求区间数">
            {Array.from({ length: MAX_BINS }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={cfg.requested === n}
                onClick={() => onDispatch({ type: 'set-requested', key, requested: n })}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="settings-row">
            <span className="label">边界值</span>
            <input
              type="text"
              className={`manual ${bucket.error ? 'invalid' : ''}`}
              value={cfg.manualDraft}
              spellCheck={false}
              aria-label="手工边界值，用逗号分隔"
              aria-invalid={Boolean(bucket.error)}
              onChange={(e) => onDispatch({ type: 'set-manual-draft', key, text: e.target.value })}
              onBlur={() => onDispatch({ type: 'commit-manual', key })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onDispatch({ type: 'commit-manual', key });
              }}
            />
          </div>
          <div className="settings-row">
            <span className="note">
              左含右不含，最后一段两端都含。边界用逗号分隔
              {scale ? `，当前：${scale.bins.map((b) => fmtEdge(b.lo)).join(', ')}, ${fmtEdge(scale.bins[scale.bins.length - 1].hi)}` : ''}。
            </span>
          </div>
          {bucket.error ? (
            <div className="status error">
              {bucket.error}
              {bucket.usingLastGood ? ' — 地图继续使用上一份可用色阶。' : ' — 还没有可用的旧边界，图例留空。'}
            </div>
          ) : null}
          <div className="band-actions">
            <button className="btn" type="button" onClick={() => onDispatch({ type: 'seed-manual', key })}>
              按数据重铺
            </button>
            <button
              className="btn"
              type="button"
              disabled={!cfg.manualCommitted || cfg.manualCommitted === cfg.manualDraft}
              onClick={() => onDispatch({ type: 'revert-manual', key })}
            >
              回到上次可用
            </button>
            {cfg.manualCommitted ? (
              <span className="note mono">上次可用：{cfg.manualCommitted}</span>
            ) : null}
          </div>
        </>
      )}

      {scale ? (
        <div className="boundary-chips" aria-label="当前实际边界">
          {scale.bins.map((b, i) => (
            <span className="boundary-chip" key={i}>
              B{i + 1} {fmtEdge(b.lo)}
              {b.hiInc ? ` ≤ 值 ≤ ${fmtEdge(b.hi)}` : ` ≤ 值 < ${fmtEdge(b.hi)}`}
            </span>
          ))}
        </div>
      ) : null}

      {state.link === 'shared' ? (
        <div className="note">两期共用：这里改的边界同时作用于两张图与图例。</div>
      ) : null}
    </div>
  );
}
