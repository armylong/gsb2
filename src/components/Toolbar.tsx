import { useState } from 'react';
import { crissPreset, segmentWarnings, straightPreset, wrongWayPreset, type Lacing } from '../model/lacing';
import { deleteDoc, listSaved, loadDoc, saveDoc } from '../model/storage';

interface Props {
  lacing: Lacing;
  sourceName: string;
  cursor: number;
  onLoadPreset: (lacing: Lacing, name: string) => void;
  onCursor: (cursor: number) => void;
}

export function Toolbar({ lacing, sourceName, cursor, onLoadPreset, onCursor }: Props) {
  const [name, setName] = useState(sourceName);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const warnings = segmentWarnings(lacing);
  const total = lacing.passes.length;
  const saved = listSaved();

  const flash = (msg: string) => {
    setMessage(msg);
    window.setTimeout(() => setMessage(null), 2500);
  };

  return (
    <header className="toolbar">
      <div className="toolbar-row">
        <h1>平面鞋带穿线练习</h1>
        <span className="source-chip">当前：{sourceName}</span>
        {warnings.size > 0 && (
          <span className="warn-chip strong" title={[...warnings.values()].join('\n')}>
            练习提示：{warnings.size} 处进出方向可能绕反（图中 ! 标记）
          </span>
        )}
      </div>

      <div className="toolbar-row wrap">
        <div className="btn-group">
          <span className="group-label">内置示例</span>
          <PresetButton id="straight" onLoadPreset={onLoadPreset} onTick={setTick}>
            直排式（较平直）
          </PresetButton>
          <PresetButton id="criss" onLoadPreset={onLoadPreset} onTick={setTick}>
            交叉式（X 形较多）
          </PresetButton>
          <PresetButton id="wrong" onLoadPreset={onLoadPreset} onTick={setTick}>
            绕错方向练习
          </PresetButton>
        </div>

        <div className="btn-group">
          <span className="group-label">分步检查</span>
          <button onClick={() => onCursor(cursor - 1)} disabled={cursor === 0}>
            ← 回退一步
          </button>
          <span className="cursor-readout">
            第 {cursor} / {total} 步
          </span>
          <button onClick={() => onCursor(cursor + 1)} disabled={cursor === total}>
            前进一步 →
          </button>
          <button onClick={() => onCursor(0)}>回到起点</button>
          <button onClick={() => onCursor(total)}>看完整穿法</button>
        </div>
      </div>

      <div className="toolbar-row wrap">
        <div className="btn-group">
          <span className="group-label">保存 / 读取</span>
          <input
            className="save-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="存档名"
            aria-label="存档名"
          />
          <button
            className="primary"
            onClick={() => {
              const trimmed = name.trim() || `存档-${new Date().toLocaleTimeString()}`;
              const doc = saveDoc(trimmed, lacing, sourceName);
              setName(trimmed);
              setSavedAt(doc.savedAt);
              setTick(tick + 1);
              flash(`已保存「${trimmed}」，之后可继续修改`);
            }}
          >
            保存当前穿法
          </button>
          {savedAt && <span className="muted">保存于 {new Date(savedAt).toLocaleString()}</span>}
        </div>

        <div className="btn-group">
          <span className="group-label">我的存档（{saved.length}）</span>
          {saved.length === 0 && <span className="muted">还没有存档</span>}
          {saved.map((s) => (
            <span key={s.name} className="saved-item">
              <button
                onClick={() => {
                  const doc = loadDoc(s.name);
                  if (doc) {
                    onLoadPreset(doc.lacing, doc.name);
                    setName(doc.name);
                    setSavedAt(doc.savedAt);
                    setTick(tick + 1);
                    flash(`已读取「${s.name}」，可继续改`);
                  }
                }}
              >
                {s.name}
              </button>
              <button
                className="danger small"
                onClick={() => {
                  deleteDoc(s.name);
                  setTick(tick + 1);
                  flash(`已删除「${s.name}」`);
                }}
              >
                删
              </button>
            </span>
          ))}
        </div>
      </div>

      {message && <div className="toast">{message}</div>}
      {/* tick 仅用于触发存档列表刷新 */}
      <span hidden>{tick}</span>
    </header>
  );
}

function PresetButton({
  id,
  children,
  onLoadPreset,
  onTick,
}: {
  id: 'straight' | 'criss' | 'wrong';
  children: React.ReactNode;
  onLoadPreset: (lacing: Lacing, name: string) => void;
  onTick: (n: number) => void;
}) {
  const names: Record<typeof id, string> = {
    straight: '直排式示例',
    criss: '交叉式示例',
    wrong: '绕错方向练习',
  };
  return (
    <button
      onClick={() => {
        const fn = id === 'straight' ? straightPreset : id === 'criss' ? crissPreset : wrongWayPreset;
        onLoadPreset(fn(), names[id]);
        onTick(Date.now());
      }}
    >
      {children}
    </button>
  );
}
