import type { RenderedMessage } from '../lib/template';
import { CATEGORY_LABELS } from '../lib/plural';

interface Props {
  rendered: RenderedMessage;
  showNotes?: boolean;
}

export function RenderedMessageView({ rendered, showNotes = true }: Props) {
  const { runs, notes, resolved } = rendered;
  return (
    <div className="rendered">
      <p className="rendered-text" data-testid="rendered-text">
        {runs.length === 0 ? (
          <span className="rendered-empty">（这一版没有正文）</span>
        ) : (
          runs.map((run, index) => {
            if (run.kind === 'text') return <span key={index}>{run.text}</span>;
            if (run.kind === 'slot') {
              return (
                <mark className="fill fill-slot" key={index} title={`替换位：${run.placeholderId}`}>
                  {run.text}
                </mark>
              );
            }
            if (run.kind === 'default') {
              return (
                <mark
                  className="fill fill-default"
                  key={index}
                  title="样例值为空，使用缺省文本"
                  data-note={run.noteIndex}
                >
                  {run.text}
                </mark>
              );
            }
            return (
              <mark
                className="fill fill-unknown"
                key={index}
                title="未约定的替换位，按字面显示"
                data-note={run.noteIndex}
              >
                {run.text}
              </mark>
            );
          })
        )}
      </p>

      <div className="render-meta">
        <span className={`pill pill-${resolved.source === 'exact' ? 'ok' : 'warn'}`}>
          {resolved.source === 'exact'
            ? `版本 ${CATEGORY_LABELS[resolved.requestedCategory]}`
            : `回退自 ${CATEGORY_LABELS[resolved.requestedCategory]}`}
        </span>
        {resolved.category && resolved.category !== resolved.requestedCategory ? (
          <span className="pill pill-muted">实际使用 {CATEGORY_LABELS[resolved.category]}</span>
        ) : null}
      </div>

      {showNotes && notes.length > 0 ? (
        <ol className="notes">
          {notes.map((note) => (
            <li key={note.index} className={`note note-${note.tone}`}>
              <span className="note-index">{note.index}</span>
              <div>
                <strong>{note.title}</strong>
                <p>{note.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      {showNotes && notes.length === 0 ? (
        <p className="notes-empty">这一版全部使用样例值，没有缺省或回退。</p>
      ) : null}
    </div>
  );
}
