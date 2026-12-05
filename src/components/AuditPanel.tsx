import { useMemo } from 'react';
import type { ExhibitionState, ProfileId } from '../types';
import { auditState, auditSummary, diffOrders } from '../lib/model';
import type { AuditItem, LastContentChange, LocateRequest } from '../lib/model-types';
import { CheckIcon, WarnIcon, ResetIcon, PlusIcon, LockIcon, ChevronRightIcon, InfoIcon } from './icons';

interface AuditPanelProps {
  state: ExhibitionState;
  lastChange: LastContentChange | null;
  onLocate: (req: Omit<LocateRequest, 'nonce'> & { openInspector?: boolean }) => void;
  onResetOrder: (profileId: ProfileId) => void;
  onScenarioAdd: () => void;
  onScenarioRemoveLock: () => void;
}

export function AuditPanel({
  state,
  lastChange,
  onLocate,
  onResetOrder,
  onScenarioAdd,
  onScenarioRemoveLock,
}: AuditPanelProps) {
  const items = useMemo(() => auditState(state), [state]);
  const summary = auditSummary(items);
  const itemByKey = useMemo(() => new Map(items.map((i) => [`${i.profileId}:${i.groupId}`, i])), [items]);

  return (
    <div className="audit-panel">
      <section className="audit-card audit-card--scenario">
        <h3 className="audit-card__title">
          <InfoIcon size={15} /> 公共组变更模拟
        </h3>
        <p className="audit-card__desc">
          公共组后来增加或撤掉一张图时, 下面的继承矩阵会实时重算: 不绑定照片坐标的尺寸可自动继承,
          引用了被撤封面的尺寸会标为「需核对」, 点击即可定位。
        </p>
        <div className="scenario-actions">
          <button type="button" className="btn btn--primary btn--sm" onClick={onScenarioAdd} data-focus-key="scenario-add-mist">
            <PlusIcon size={14} /> 给《雾中君山》加一张图
          </button>
          <button
            type="button"
            className="btn btn--warn btn--sm"
            onClick={onScenarioRemoveLock}
            data-focus-key="scenario-remove-lock"
          >
            <LockIcon size={13} /> 撤掉《山影序章》锁定封面 #01
          </button>
        </div>
        {lastChange && (
          <p className={`change-banner ${lastChange.kind === 'remove' ? 'change-banner--remove' : 'change-banner--add'}`}>
            {lastChange.kind === 'add' ? '已在公共组末尾新增' : '已从公共组撤除'}
            《{lastChange.groupTitle}》{lastChange.photoNo ? ` #${String(lastChange.photoNo).padStart(2, '0')}` : ''}
            ; 当前检查: <strong>{summary.inherit} 项可继承</strong>,{' '}
            <strong className={summary.review > 0 ? 'text-warn' : ''}>{summary.review} 项需核对</strong>
          </p>
        )}
      </section>

      <section className="audit-card">
        <h3 className="audit-card__title">尺寸继承矩阵</h3>
        <div className="inherit-matrix" role="table" aria-label="各尺寸对公共组变更的继承状态">
          <div className="inherit-matrix__row inherit-matrix__row--head" role="row">
            <span role="columnheader">组</span>
            <span role="columnheader">宽屏</span>
            <span role="columnheader">窄屏</span>
          </div>
          {state.groups.map((g) => {
            const wideItem = itemByKey.get(`wide:${g.id}`);
            const narrowItem = itemByKey.get(`narrow:${g.id}`);
            return (
              <div className="inherit-matrix__row" role="row" key={g.id}>
                <span className="inherit-matrix__group" role="cell">
                  《{g.title}》
                  {g.lockedCoverPhotoId && <LockIcon size={11} className="matrix-lock" />}
                </span>
                <MatrixCell item={wideItem} onLocate={onLocate} />
                <MatrixCell item={narrowItem} onLocate={onLocate} />
              </div>
            );
          })}
        </div>
      </section>

      <OrderDiffSection state={state} profileId="wide" onLocate={onLocate} onResetOrder={onResetOrder} />
      <OrderDiffSection state={state} profileId="narrow" onLocate={onLocate} onResetOrder={onResetOrder} />

      <section className="audit-card">
        <h3 className="audit-card__title">
          核对清单
          <span className={`audit-count ${summary.review > 0 ? 'audit-count--review' : ''}`}>
            {summary.review} 待核对 / {summary.inherit} 可继承
          </span>
        </h3>
        <ul className="audit-list">
          {items.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                className={`audit-item audit-item--${item.status}`}
                onClick={() => onLocate({ profileId: item.profileId, groupId: item.groupId, tone: item.status === 'review' ? 'strong' : 'soft', openInspector: item.status === 'review' })}
                data-focus-key={`audit-item:${item.key}`}
                data-focus-label={item.title}
              >
                <span className="audit-item__icon">
                  {item.status === 'review' ? <WarnIcon size={16} /> : <CheckIcon size={16} />}
                </span>
                <span className="audit-item__body">
                  <strong>{item.title}</strong>
                  <small>{item.detail}</small>
                </span>
                <ChevronRightIcon size={16} className="audit-item__go" />
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function MatrixCell({ item, onLocate }: { item?: AuditItem; onLocate: AuditPanelProps['onLocate'] }) {
  if (!item) return <span className="matrix-cell" role="cell">—</span>;
  const review = item.status === 'review';
  return (
    <span className="matrix-cell" role="cell">
      <button
        type="button"
        className={`matrix-chip matrix-chip--${item.status}`}
        onClick={() => onLocate({ profileId: item.profileId, groupId: item.groupId, tone: review ? 'strong' : 'soft', openInspector: review })}
        aria-label={`${item.title}: ${review ? '需核对, 点击定位' : '可继承, 点击定位'}`}
      >
        {review ? <WarnIcon size={12} /> : <CheckIcon size={12} />}
        {review ? '需核对' : '继承'}
      </button>
    </span>
  );
}

function OrderDiffSection({
  state,
  profileId,
  onLocate,
  onResetOrder,
}: {
  state: ExhibitionState;
  profileId: ProfileId;
  onLocate: AuditPanelProps['onLocate'];
  onResetOrder: (p: ProfileId) => void;
}) {
  const profile = state[profileId];
  const diffs = useMemo(() => diffOrders(state, profileId), [state, profileId]);
  const moved = diffs.filter((d) => d.moved);

  return (
    <section className="audit-card">
      <h3 className="audit-card__title">
        {profile.name} · 顺序差异
        {profile.orderCustomized ? (
          <span className="tiny-tag tiny-tag--diff">临时改组</span>
        ) : (
          <span className="tiny-tag tiny-tag--same">与共同布局一致</span>
        )}
        {profile.orderCustomized && (
          <button type="button" className="btn btn--ghost btn--xs audit-reset" onClick={() => onResetOrder(profileId)}>
            <ResetIcon size={12} /> 恢复共同顺序
          </button>
        )}
      </h3>
      {moved.length === 0 ? (
        <p className="diff-ok">
          <CheckIcon size={14} /> 所有组都按共同布局的浏览顺序排列, 没有临时改动。
        </p>
      ) : (
        <ul className="diff-list">
          {moved.map((d) => (
            <li key={d.groupId}>
              <button
                type="button"
                className="diff-item"
                onClick={() => onLocate({ profileId, groupId: d.groupId, tone: 'soft' })}
                data-focus-key={`diff-item:${profileId}:${d.groupId}`}
              >
                <span className="diff-item__title">《{d.title}》</span>
                <span className={`diff-item__delta ${d.delta !== null && d.delta > 0 ? 'is-down' : 'is-up'}`}>
                  {d.from < 0 ? '共同布局中不存在' : d.delta! > 0 ? `第 ${d.from + 1} → ${d.to + 1} 位(下移 ${d.delta})` : `第 ${d.from + 1} → ${d.to + 1} 位(上移 ${-d.delta!})`}
                </span>
                <ChevronRightIcon size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
