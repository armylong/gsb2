import type { SanitizeResult } from '../skin/sanitizer';

interface Props {
  result: SanitizeResult;
  expanded: boolean;
}

const SEVERITY_LABEL: Record<string, string> = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
  info: '提示',
};

export function FindingsPanel({ result, expanded }: Props) {
  const list = result.findings;
  const shown = expanded ? list : list.slice(0, 8);
  return (
    <section className="findings" data-testid="findings" aria-label="安全审计">
      <div className="findings-head">
        <h3>安全审计 · {list.length} 项</h3>
        <p>
          放行 {result.stats.declarationsAccepted} / 拒绝 {result.stats.declarationsRejected} 条声明 ·
          规则 {result.stats.rulesAccepted} 生效 / {result.stats.rulesRejected} 丢弃
        </p>
      </div>
      {list.length === 0 ? (
        <p className="findings-empty" data-testid="findings-empty">
          无拦截。当前输入仅包含放行的外观属性与作用域内选择器。
        </p>
      ) : (
        <ul className="finding-list" data-testid="finding-list">
          {shown.map((f, i) => (
            <li key={`${f.category}-${i}`} className={`finding finding-${f.severity}`} data-category={f.category}>
              <div className="finding-line">
                <span className={`sev sev-${f.severity}`}>{SEVERITY_LABEL[f.severity] ?? f.severity}</span>
                <span className="finding-title">{f.title}</span>
                <span className="finding-cat">{f.category}</span>
              </div>
              <p className="finding-detail">{f.detail}</p>
              {f.raw ? <pre className="finding-raw">{f.raw}</pre> : null}
            </li>
          ))}
        </ul>
      )}
      {!expanded && list.length > shown.length ? (
        <p className="findings-more">还有 {list.length - shown.length} 项, 点击「查看审计详情」展开。</p>
      ) : null}
      {expanded ? <SanitizedCss result={result} /> : null}
    </section>
  );
}

function SanitizedCss({ result }: { result: SanitizeResult }) {
  return (
    <div className="sanitized-out">
      <h4>净化后实际注入的 CSS</h4>
      {result.css ? (
        <pre className="sanitized-css" data-testid="sanitized-css">
          {result.css}
        </pre>
      ) : (
        <p className="findings-empty" data-testid="sanitized-css-empty">
          输出为空: 所有规则均被拒绝, 或输出自检未通过 (fail closed)。
        </p>
      )}
    </div>
  );
}
