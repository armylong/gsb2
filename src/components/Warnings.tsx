import type { DocWarning } from '../types';

interface Props {
  warnings: DocWarning[];
  resolved: DocWarning[];
  textOf: (id: string) => string;
  onJump: (id: string) => void;
}

const KIND_LABEL: Record<DocWarning['kind'], string> = {
  skip: '跳层级',
  duplicate: '同名标题',
  empty: '缺失正文',
};

/** 问题提示列表：每条可定位到具体标题；修好后进入“已解决”便于确认 */
export default function Warnings({ warnings, resolved, textOf, onJump }: Props) {
  return (
    <section className="warnings">
      <h2 className="panel-title">
        问题提示 <span className="badge warn">{warnings.length}</span>
      </h2>
      {warnings.length === 0 && <p className="dim">当前没有未解决的提示。</p>}
      {warnings.map((w) => (
        <div key={w.id} className={`warn-item ${w.kind}`}>
          <span className="badge warn">{KIND_LABEL[w.kind]}</span>
          <span className="warn-msg">{w.message}</span>
          <span className="warn-locs">
            {w.headingIds.map((id, i) => (
              <button key={id} className="chip" onClick={() => onJump(id)}>
                ⌖ {textOf(id)}#{i + 1}
              </button>
            ))}
          </span>
        </div>
      ))}
      {resolved.length > 0 && (
        <>
          <h3 className="panel-sub">已解决（本次会话）</h3>
          {resolved.map((w) => (
            <div key={w.id} className="warn-item resolved">
              <span className="badge ok">✓</span>
              <span className="warn-msg">{w.message}</span>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
