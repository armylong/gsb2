import type { PersistedState, ProofData } from '../types';
import { MedalSvg } from './MedalSvg';
import { VersionCompare } from './VersionCompare';

const RESUME_SIZE = 260;

interface ResumeDialogProps {
  state: PersistedState;
  /** 最后一份命名校样（按更新时间）；没有任何命名校样时为 null */
  lastVersionProof: ProofData | null;
  lastVersionName: string | null;
  variant: Parameters<typeof MedalSvg>[0]['variant'];
  onKeepDraft: () => void;
  onLoadVersion: (proof: ProofData) => void;
}

/**
 * 重开页面且上次关闭时有未保存编辑：并排显示未保存草稿与最后一份命名校样，
 * 由用户选择接着改哪一份。
 */
export function ResumeDialog({
  state,
  lastVersionProof,
  lastVersionName,
  variant,
  onKeepDraft,
  onLoadVersion,
}: ResumeDialogProps) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="未保存编辑恢复">
      <div className="modal modal-wide">
        <header className="modal-head">
          <h2>上次关闭时有未保存的编辑</h2>
        </header>
        <p className="muted">
          左侧是关闭前自动记下的草稿（保存于 {new Date(state.draftSavedAt).toLocaleString('zh-CN')}
          ），右侧是最近一份命名校样{lastVersionName ? `「${lastVersionName}」` : ''}
          。请选择从哪一份接着改。
        </p>

        {lastVersionProof ? (
          <VersionCompare
            left={{ name: '未保存草稿', proof: state.draft }}
            right={{ name: lastVersionName ?? '最后一份命名校样', proof: lastVersionProof }}
            variant={variant}
            highlight={null}
            onHighlight={() => undefined}
          />
        ) : (
          <div className="medal-row">
            <figure className="compare-card">
              <figcaption>未保存草稿</figcaption>
              <MedalSvg proof={state.draft} variant={variant} size={RESUME_SIZE} />
            </figure>
            <p className="muted">目前还没有任何命名校样，只能从草稿继续。</p>
          </div>
        )}

        <footer className="modal-foot">
          <div className="btn-row">
            <button type="button" className="btn btn-primary" onClick={onKeepDraft}>
              保留未保存草稿，接着改
            </button>
            {lastVersionProof && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => onLoadVersion(lastVersionProof)}
              >
                放弃草稿，打开「{lastVersionName}」
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
