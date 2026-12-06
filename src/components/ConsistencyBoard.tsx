import { useState } from 'react';
import { MONTH_LABEL, MONTH_IDS } from '../lib/model.ts';
import type { Action, AppState } from '../lib/state.ts';
import { chartAudits, type ChartAudit } from '../lib/audits.ts';

export function ConsistencyBoard({
  state,
  audits,
  dispatch,
}: {
  state: AppState;
  audits: ReturnType<typeof chartAudits>;
  dispatch: (a: Action) => void;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const cards: Array<{ key: string; audit: ChartAudit }> = MONTH_IDS.map((m) => ({
    key: m,
    audit: audits[m],
  }));
  const unique = state.link === 'shared' ? cards.slice(0, 1) : cards;

  return (
    <section className="section" aria-labelledby="audit-heading">
      <h2 id="audit-heading">一致性自检</h2>
      <p className="lede">
        每次改边界、换口径或切共用方式都会重算：有数据的区块必须有归属、相同的数只能落一段、图例计数
        与地图着色对齐、区间有序不重叠。
      </p>
      <div className="audit-list">
        {unique.map(({ key, audit }) => (
          <AuditCard
            key={key}
            title={audit.sharedView ? '两张图（两期合并）' : `${MONTH_LABEL[key as 'mar' | 'apr']}图`}
            audit={audit}
            open={openKey === key}
            onToggle={() => setOpenKey(openKey === key ? null : key)}
          />
        ))}
      </div>
      <div className="band-actions">
        <span className="note">自检只提示，不替你改边界；边界始终由上面三份配置决定。</span>
        <button
          className="btn"
          type="button"
          onClick={() => {
            const shared = state.link === 'shared';
            dispatch({ type: 'copy-bucket', from: 'mar', to: shared ? 'shared' : 'apr' });
          }}
        >
          把三月的配置复制到{state.link === 'shared' ? '共用' : '四月'}
        </button>
      </div>
    </section>
  );
}

function AuditCard({
  title,
  audit,
  open,
  onToggle,
}: {
  title: string;
  audit: ChartAudit;
  open: boolean;
  onToggle: () => void;
}) {
  const { report } = audit;
  return (
    <div className={`audit-card ${report.ok ? 'ok' : 'bad'}`}>
      <div className="audit-head">
        <span className={`audit-badge ${report.ok ? 'ok' : 'bad'}`} aria-hidden="true">
          {report.ok ? '✓' : '!'}
        </span>
        <span className="audit-title">{title}</span>
        <span className="note">{report.summary}</span>
        <button className="btn" type="button" onClick={onToggle} aria-expanded={open}>
          {open ? '收起' : '明细'}
        </button>
      </div>
      {open ? (
        <ul className="audit-checks">
          {report.checks.map((c) => (
            <li key={c.id} className={c.ok ? '' : 'fail'}>
              <span className="mark" aria-hidden="true">
                {c.ok ? '✓' : '✗'}
              </span>
              <span className="check-label">{c.label}</span>
              <span className="check-detail">{c.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
