import { useMemo, useState } from "react";
import { formatClock, formatDuration } from "../sim/engine";
import { LAYOUT_LABEL } from "../sim/types";
import type { DispatchInput, Layout, PageContent, SignConfig, SignSnapshot } from "../sim/types";

interface Props {
  configs: SignConfig[];
  signs: SignSnapshot[];
  now: number;
  onSend: (input: DispatchInput) => void;
}

const emptyDraft = {
  title: "临时通知",
  subtitle: "请留意最新安排",
  footer: "演练 · 2026-12-03",
  layout: "standard" as Layout,
  ttlSec: "180",
  targets: [] as string[],
};

export function Composer({ configs, signs, now, onSend }: Props) {
  const [draft, setDraft] = useState(emptyDraft);
  const [error, setError] = useState<string | null>(null);

  const preview: PageContent = useMemo(
    () => ({
      title: draft.title.trim() || "（未填标题）",
      subtitle: draft.subtitle.trim(),
      footer: draft.footer.trim(),
      layout: draft.layout,
    }),
    [draft],
  );

  const toggleTarget = (id: string) => {
    setDraft((d) => ({
      ...d,
      targets: d.targets.includes(id)
        ? d.targets.filter((t) => t !== id)
        : [...d.targets, id],
    }));
    setError(null);
  };

  const send = () => {
    const ttlSec = Number(draft.ttlSec);
    if (!Number.isFinite(ttlSec) || ttlSec < 5) {
      setError("有效期至少 5 秒");
      return;
    }
    if (draft.targets.length === 0) {
      setError("至少勾选一块门牌");
      return;
    }
    onSend({
      content: preview,
      targets: draft.targets,
      ttlMs: Math.round(ttlSec) * 1000,
      note: "手动发稿",
    });
    setError(null);
  };

  const signById = (id: string) => signs.find((s) => s.config.id === id)!;

  return (
    <section className="panel composer">
      <div className="panel__head">
        <h2>发一版新稿</h2>
        <span className="hint">同一份稿可只发给部分门牌</span>
      </div>

      <div className="composer__grid">
        <div className="field">
          <label htmlFor="title">标题</label>
          <input
            id="title"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="subtitle">副标题</label>
          <input
            id="subtitle"
            value={draft.subtitle}
            onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="footer">落款</label>
          <input
            id="footer"
            value={draft.footer}
            onChange={(e) => setDraft({ ...draft, footer: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="layout">版面</label>
          <select
            id="layout"
            value={draft.layout}
            onChange={(e) => setDraft({ ...draft, layout: e.target.value as Layout })}
          >
            {(Object.keys(LAYOUT_LABEL) as Layout[]).map((l) => (
              <option key={l} value={l}>
                {LAYOUT_LABEL[l]}
                {l !== "standard" ? "（触发版面切换）" : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="ttl">有效期（秒）</label>
          <input
            id="ttl"
            type="number"
            min={5}
            step={5}
            value={draft.ttlSec}
            onChange={(e) => setDraft({ ...draft, ttlSec: e.target.value })}
          />
        </div>
      </div>

      <div className="targets">
        <span className="targets__label">发给</span>
        {configs.map((config) => {
          const sign = signById(config.id);
          const active = draft.targets.includes(config.id);
          const busy = sign.active || sign.queue.length > 0 || !sign.power;
          return (
            <button
              key={config.id}
              type="button"
              className={`target ${active ? "target--on" : ""}`}
              onClick={() => toggleTarget(config.id)}
              aria-pressed={active}
            >
              <strong>{config.name}</strong>
              <small>
                {busy
                  ? [
                      sign.active && "刷新中",
                      sign.queue.length > 0 && `排 ${sign.queue.length}`,
                      !sign.power && "断电",
                    ]
                      .filter(Boolean)
                      .join(" / ")
                  : "空闲"}
              </small>
            </button>
          );
        })}
      </div>

      <div className="composer__foot">
        <p className="preview-note">
          预览：『{preview.title}』 · {LAYOUT_LABEL[preview.layout]} · 有效{" "}
          {formatDuration(Math.max(0, (Number(draft.ttlSec) || 0) * 1000))}，过期于{" "}
          {formatClock(now + Math.max(0, Number(draft.ttlSec) || 0) * 1000)}
        </p>
        <button type="button" className="primary" onClick={send}>
          发稿
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
