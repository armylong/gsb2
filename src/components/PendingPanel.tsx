import { useMemo } from 'react';
import { useApp } from '../state/AppState';
import {
  describeSegment,
  formatCallNumber,
  formatPrefix,
  parseCallNumber,
  parsePartial,
} from '../model/callNumber';
import {
  formatGap,
  locateFull,
  locatePartial,
  type LocateResult,
} from '../model/locate';
import type { PendingLabel } from '../model/types';
import { CallNumberView, PartialCallNumberView } from './CallNumberView';

export interface ShelfHighlight {
  layerId: string;
  leftId: string | null;
  rightId: string | null;
}

export function resultToHighlight(result: LocateResult | null): ShelfHighlight | null {
  if (!result) return null;
  if (result.kind === 'full') {
    return {
      layerId: result.gap.layerId,
      leftId: result.gap.leftBook?.id ?? null,
      rightId: result.gap.rightBook?.id ?? null,
    };
  }
  if (result.groups.length === 0) return null;
  const first = result.groups[0];
  return {
    layerId: first.layerId,
    leftId: first.gap.leftBook?.id ?? null,
    rightId: first.gap.rightBook?.id ?? null,
  };
}

export function PendingPanel() {
  const { state, dispatch } = useApp();
  const sample = state.sample;

  const freeResult = useMemo<LocateResult | 'invalid' | null>(() => {
    const raw = state.freeInput.trim();
    if (!raw) return null;
    const full = parseCallNumber(raw);
    if (full) return locateFull(sample, full);
    const partial = parsePartial(raw);
    if (partial) return locatePartial(sample, partial);
    return 'invalid';
  }, [state.freeInput, sample]);

  const active: PendingLabel | null =
    sample.pending.find((p) => p.id === state.activePendingId) ?? null;

  const activeResult = useMemo<LocateResult | null>(() => {
    if (!active) return null;
    return active.full
      ? locateFull(sample, active.full)
      : active.partial
        ? locatePartial(sample, active.partial)
        : null;
  }, [active, sample]);

  const shown: LocateResult | 'invalid' | null = freeResult ?? activeResult;

  return (
    <div className="panel pending-panel">
      <h2>待归位标签</h2>

      <div className="free-input">
        <label htmlFor="free-label">手动输入一张标签（支持 * 与留空表示看不清）</label>
        <input
          id="free-label"
          type="text"
          placeholder="例如 H 31 .2* 或 F 2* 或 K * .7"
          value={state.freeInput}
          onChange={(e) => dispatch({ type: 'SET_FREE_INPUT', value: e.target.value })}
        />
        {freeResult === 'invalid' && (
          <p className="error-text">无法识别：完整编号形如 “F 27 .19 /1”，部分编号可用 *。</p>
        )}
      </div>

      <ul className="pending-list">
        {sample.pending.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className={
                state.activePendingId === p.id ? 'pending-item is-active' : 'pending-item'
              }
              onClick={() =>
                dispatch({
                  type: 'SELECT_PENDING',
                  id: state.activePendingId === p.id ? null : p.id,
                })
              }
            >
              <span className="pending-label">
                {p.full ? (
                  <CallNumberView call={p.full} />
                ) : (
                  <PartialCallNumberView partial={p.partial!} />
                )}
              </span>
              <span className="pending-kind">{p.full ? '完整标签' : '部分/看不清'}</span>
            </button>
          </li>
        ))}
      </ul>

      <div className="locate-result">
        {shown && shown !== 'invalid' && (
          <ResultCard
            result={shown}
            source={freeResult ? '手动输入' : '待归位列表'}
            note={freeResult ? undefined : active?.note}
          />
        )}
        {(!shown || shown === 'invalid') && (
          <p className="hint-text">
            选中或输入一张标签后，这里给出层、夹口和首先区分的段；看不清时只给候选范围，不直接给一个位置。
          </p>
        )}
      </div>
    </div>
  );
}

/** 供 App 计算当前应高亮的书架夹口 */
export function useCurrentHighlight(): ShelfHighlight | null {
  const { state } = useApp();
  const sample = state.sample;
  return useMemo(() => {
    const raw = state.freeInput.trim();
    if (raw) {
      const full = parseCallNumber(raw);
      if (full) return resultToHighlight(locateFull(sample, full));
      const partial = parsePartial(raw);
      if (partial) return resultToHighlight(locatePartial(sample, partial));
      return null;
    }
    const active = sample.pending.find((p) => p.id === state.activePendingId);
    if (!active) return null;
    if (active.full) return resultToHighlight(locateFull(sample, active.full));
    if (active.partial) return resultToHighlight(locatePartial(sample, active.partial));
    return null;
  }, [state.freeInput, state.activePendingId, sample]);
}

function ResultCard({
  result,
  source,
  note,
}: {
  result: LocateResult;
  source: string;
  note?: string;
}) {
  const { dispatch } = useApp();

  if (result.kind === 'full') {
    const r = result;
    return (
      <article className="result-card full-result">
        <header>
          <h3>{source} · 完整标签定位</h3>
          <CallNumberView call={r.call} />
        </header>
        {note && <p className="note">{note}</p>}
        <p>
          应放在 <strong>{r.layerName}</strong>，夹口：
          <strong>{formatGap(r.gap)}</strong>。
        </p>
        <div className="segment-hint">
          <p>
            与左邻
            {r.gap.leftBook ? `《${r.gap.leftBook.title}》` : '（层首，无左邻）'}
            首先区分的段：
            {r.firstSegmentLeft ? (
              <strong>
                {describeSegment(r.firstSegmentLeft.kind, r.firstSegmentLeft.subIndex)}
              </strong>
            ) : (
              <span>左邻就是同号副本，编号无法再区分，按副本身份（书名）确认。</span>
            )}
          </p>
          <p>
            与右邻
            {r.gap.rightBook ? `《${r.gap.rightBook.title}》` : '（层尾，无右邻）'}
            首先区分的段：
            {r.firstSegmentRight ? (
              <strong>
                {describeSegment(r.firstSegmentRight.kind, r.firstSegmentRight.subIndex)}
              </strong>
            ) : (
              <span>右邻就是同号副本，编号无法再区分，按副本身份（书名）确认。</span>
            )}
          </p>
        </div>

        <div className="copy-box">
          <h4>同号与册号说明</h4>
          <p>
            架上完整号码相同的有 <strong>{r.exactCopies.length}</strong> 本
            {r.exactCopies.length > 0 && (
              <>
                ：
                {r.exactCopies.map((b) => (
                  <button
                    type="button"
                    className="link-button"
                    key={b.id}
                    onClick={() => dispatch({ type: 'SELECT_BOOK', id: b.id })}
                  >
                    {b.title}
                  </button>
                ))}
              </>
            )}
            。新标签应作为又一副本，排在同号组旁。
          </p>
          <p>
            前缀 {formatPrefix(r.call)} 下共 {r.samePrefixCopies.length} 本（含不同册号）。
            {r.call.volume === null &&
              ' 本标签缺册号：它排在所有明确册号（如 /1）之前，不要并进第 1 册。'}
            {r.call.volume === 1 &&
              ' 本标签明确是第 1 册：与“缺册号”的同前缀书分开计数、分开摆放。'}
          </p>
        </div>
      </article>
    );
  }

  const r = result;
  return (
    <article className="result-card partial-result">
      <header>
        <h3>{source} · 部分标签，只给候选范围</h3>
      </header>
      {note && <p className="note">{note}</p>}
      {r.groups.length === 0 ? (
        <p className="error-text">
          架上没有任何书符合这些能看清的段，先确认是不是整层或类目记错了。
        </p>
      ) : (
        <>
          <p>
            符合条件的书共 <strong>{r.matchedBooks.length}</strong> 本，跨{' '}
            <strong>{new Set(r.groups.map((g) => g.layerId)).size}</strong> 层；候选编号范围：
            <strong>
              {r.rangeFrom ? formatCallNumber(r.rangeFrom.call) : '—'}
              {' ~ '}
              {r.rangeTo ? formatCallNumber(r.rangeTo.call) : '—'}
            </strong>
            。无法只给一个位置，请到架上逐段核对。
          </p>
          <ul className="candidate-list">
            {r.groups.map((g) => (
              <li key={formatCallNumber(g.call)}>
                <CallNumberView call={g.call} />
                <span className="candidate-meta">
                  {g.layerName} · {g.books.length} 本 · 夹口 {formatGap(g.gap)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}
