import type { DocIssue } from '../domain/validation';
import type { LangCode } from '../types';

const KIND_LABEL: Record<DocIssue['kind'], string> = {
  'missing-paragraph': '缺段',
  'orphan-paragraph': '单边段落',
  'order-mismatch': '顺序错位',
  'empty-paragraph': '空段',
  'footnote-ref-missing': '脚注引用缺失',
  'footnote-unused': '脚注未使用',
};

interface Props {
  issues: DocIssue[];
  onJump: (lang: LangCode, paragraphId: string) => void;
  onAlign: () => void;
}

export function IssuePanel({ issues, onJump, onAlign }: Props) {
  return (
    <section className="issue-panel" aria-label="双语核对问题">
      <div className="issue-head">
        <h3>
          双语核对{issues.length === 0 ? '：全部通过' : `：${issues.length} 个问题`}
        </h3>
        <button
          type="button"
          onClick={onAlign}
          disabled={!issues.some((i) => i.kind === 'order-mismatch' || i.kind === 'missing-paragraph' || i.kind === 'orphan-paragraph')}
        >
          以中文顺序对齐并补空段
        </button>
      </div>
      {issues.length > 0 && (
        <ul className="issue-list" role="list">
          {issues.map((issue, i) => (
            <li
              key={`${issue.kind}-${issue.lang}-${issue.paragraphId}-${i}`}
              className={`issue issue-${issue.kind}`}
              data-testid={`issue-${i}`}
            >
              <span className="issue-kind">{KIND_LABEL[issue.kind]}</span>
              <span className="issue-msg">{issue.message}</span>
              {issue.paragraphId && (
                <button
                  type="button"
                  onClick={() =>
                    onJump(
                      (issue.lang ?? 'zh') as LangCode,
                      issue.paragraphId!,
                    )
                  }
                >
                  跳到段落
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
