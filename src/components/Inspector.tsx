import type { FlatHeading } from '../model';

interface Props {
  heading: FlatHeading | null;
  affectedHeadings: FlatHeading[];
  onUpdate: (id: string, patch: { fontSize?: number; outlineLevel?: number }) => void;
  onJump: (id: string) => void;
}

/** 选中标题的编辑面板：字号（视觉）与提纲层级（结构）分开调整 */
export default function Inspector({ heading, affectedHeadings, onUpdate, onJump }: Props) {
  if (!heading) {
    return (
      <section className="inspector">
        <h2 className="panel-title">标题调整</h2>
        <p className="dim">在正文或提纲中点选一个标题后，可在这里分别调整它的显示字号和提纲层级。</p>
      </section>
    );
  }
  return (
    <section className="inspector">
      <h2 className="panel-title">标题调整</h2>
      <div className="insp-name">「{heading.text}」</div>
      <label className="insp-row">
        <span>显示字号：{heading.fontSize}px</span>
        <input
          type="range"
          min={12}
          max={32}
          value={heading.fontSize}
          onChange={(e) => onUpdate(heading.id, { fontSize: Number(e.target.value) })}
          aria-label="显示字号"
        />
      </label>
      <div className="insp-row">
        <span>提纲层级：</span>
        <div className="level-btns" role="group" aria-label="提纲层级">
          {[1, 2, 3, 4].map((l) => (
            <button
              key={l}
              className={heading.outlineLevel === l ? 'lvl on' : 'lvl'}
              onClick={() => onUpdate(heading.id, { outlineLevel: l })}
            >
              H{l}
            </button>
          ))}
        </div>
      </div>
      <div className="insp-row affected">
        <span>被带动的后续小节：{affectedHeadings.length} 个</span>
        {affectedHeadings.map((h) => (
          <button key={h.id} className="chip" onClick={() => onJump(h.id)}>
            ⚡ {h.text}（H{h.outlineLevel}）
          </button>
        ))}
      </div>
    </section>
  );
}
