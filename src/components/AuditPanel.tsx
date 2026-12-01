import type { LanguageCode, MessageDef, SampleValues } from '../types';
import { CATEGORY_LABELS, pluralCategory } from '../lib/plural';
import { renderTemplate, type AuditMessageReport, type AuditVariantRow } from '../lib/template';
import { LANGUAGE_LABELS } from '../lib/labels';

interface Props {
  report: AuditMessageReport;
  message: MessageDef;
  values: SampleValues;
  activeCount: number;
  onInspectVariant: (language: LanguageCode, category: string) => void;
}

export function AuditPanel({ report, message, values, activeCount, onInspectVariant }: Props) {
  return (
    <section className="audit" aria-label="全量检查">
      <header className="audit-head">
        <div>
          <h2>全量检查</h2>
          <p className="muted">
            检查这套消息的每个语言、每个会被数量命中的正文版本；包含当前页面没有打开的版本。
          </p>
        </div>
        <div className="audit-summary">
          <span className={report.errors > 0 ? 'count count-error' : 'count'}>
            {report.errors} 个错误
          </span>
          <span className={report.warnings > 0 ? 'count count-warn' : 'count'}>
            {report.warnings} 个提醒
          </span>
          <span className="count count-muted">{report.checked} 个版本已查</span>
        </div>
      </header>

      <div className="audit-languages">
        {report.languages.map((language) => (
          <article key={language.language} className="audit-language">
            <header>
              <h3>{LANGUAGE_LABELS[language.language]}</h3>
              <p className="muted small">
                整数数量 0–999 覆盖 {language.countsCovered} 种取值；已检查 {language.checked} 个版本
              </p>
            </header>

            {language.rows.length === 0 ? (
              <p className="empty-block">该语言还没有任何版本，运行时只能整段回退。</p>
            ) : null}

            <ul className="audit-rows">
              {language.rows.map((row) => (
                <AuditRowView
                  key={row.category}
                  row={row}
                  message={message}
                  language={language.language}
                  values={values}
                  activeCount={activeCount}
                  onInspectVariant={onInspectVariant}
                />
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}

interface RowProps {
  row: AuditVariantRow;
  message: MessageDef;
  language: LanguageCode;
  values: SampleValues;
  activeCount: number;
  onInspectVariant: (language: LanguageCode, category: string) => void;
}

function AuditRowView({ row, message, language, values, activeCount, onInspectVariant }: RowProps) {
  const variant = row.variant;
  const hitNow = (message.plural ? pluralCategory(language, activeCount) : 'other') === row.category;
  const rowValues: SampleValues = {
    ...values,
    count: row.representative ?? values.count,
  };
  const sample = variant ? renderTemplate(message, language, variant.template, rowValues) : null;

  return (
    <li className={`audit-row audit-${row.impact}`}>
      <div className="audit-row-head">
        <span className={`variant-badge${hitNow ? ' is-hit' : ''}`}>{CATEGORY_LABELS[row.category]}</span>
        {row.reachable ? (
          <span className="tag tag-live">数量可达</span>
        ) : (
          <span className="tag tag-muted">整数不命中</span>
        )}
        {row.representative !== null ? (
          <span className="tag tag-muted">代表值 {row.representative}</span>
        ) : null}
        {row.counts.length > 0 ? (
          <span className="tag tag-muted tag-wrap" title={row.counts.join(' / ')}>
            边界 {row.counts.slice(0, 6).join(' / ')}
            {row.counts.length > 6 ? ` … 共 ${row.counts.length} 个` : ''}
          </span>
        ) : null}
        <button type="button" className="link" onClick={() => onInspectVariant(language, row.category)}>
          在编辑器定位
        </button>
      </div>

      {variant ? (
        <>
          <p className="audit-template">{variant.template || '（空正文）'}</p>
          {sample ? (
            <p className="audit-sample" aria-label="代表值渲染">
              代表值 {rowValues.count} 渲染：{sample.runs.map((run) => run.text).join('')}
            </p>
          ) : null}
        </>
      ) : (
        <p className="audit-template is-missing">该语言没有这个版本。</p>
      )}

      {row.check ? (
        <div className="audit-slots">
          {row.check.usage.map((entry) => (
            <span key={entry.id} className="slot-chip is-static">
              {'{'}{entry.id}{'}'} ×{entry.count}
            </span>
          ))}
          {row.check.unknownSlots.map((name) => (
            <span key={name} className="slot-chip is-static is-unknown">
              {'{'}{name}{'}'}
            </span>
          ))}
        </div>
      ) : null}

      {row.issues.length > 0 ? (
        <ul className="inline-issues">
          {row.issues.map((issue, index) => (
            <li key={`${issue.code}-${index}`} className={`issue issue-${issue.severity}`}>
              {issue.message}
            </li>
          ))}
        </ul>
      ) : (
        <p className="inline-ok">结构和替换位都符合约定。</p>
      )}
    </li>
  );
}
