import { useCallback, useEffect, useMemo, useState } from 'react';
import { GROUPS, CHARACTERS, CLASSROOM_PACK, getCharacter } from './data/characters';
import { buildSampleAttempts, evaluateCharacter } from './lib/checker';
import { loadState, makeId, saveState } from './lib/storage';
import type { Attempt, Point, ProfileId, ReplayRequest, SessionMap } from './types';
import { GridBoard } from './components/GridBoard';
import { RulePanel } from './components/RulePanel';
import { HistoryPanel, SampleBar } from './components/HistoryPanel';
import { ExportDialog } from './components/ExportDialog';
import { ToastStack, type ToastData } from './components/ui';

type ViewMode = 'practice' | 'single';

export default function App() {
  const initial = useMemo(() => loadState(), []);
  const [sessions, setSessions] = useState<SessionMap>(initial.sessions ?? {});
  const [profileId, setProfileId] = useState<ProfileId>(initial.profileId ?? 'A');
  const [charId, setCharId] = useState<string>(
    initial.charId && CHARACTERS.some((c) => c.id === initial.charId) ? initial.charId : 'wang',
  );
  const [diagonals, setDiagonals] = useState<boolean>(initial.diagonals ?? false);
  const [viewMode, setViewMode] = useState<ViewMode>('practice');
  const [singleStrokeId, setSingleStrokeId] = useState<string | null>(null);
  const [replay, setReplay] = useState<ReplayRequest | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastData[]>([]);

  const char = getCharacter(charId);
  const group = GROUPS.find((g) => g.id === char.groupId) ?? GROUPS[0];
  const attempts: Attempt[] = sessions[charId] ?? [];

  const evalA = useMemo(
    () => evaluateCharacter(char, attempts, char.profiles[0]),
    [char, attempts],
  );
  const evalB = useMemo(
    () => evaluateCharacter(char, attempts, char.profiles[1]),
    [char, attempts],
  );
  const evalActive = profileId === 'A' ? evalA : evalB;

  // 本地持久化（纯本地，无网络请求）
  useEffect(() => {
    saveState({ sessions, profileId, charId, diagonals });
  }, [sessions, profileId, charId, diagonals]);

  const notify = useCallback((text: string, kind: ToastData['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-2), { id, text, kind }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const addAttempt = useCallback(
    (points: Point[]) => {
      const attempt: Attempt = {
        id: makeId('draw'),
        charId,
        points,
        createdAt: Date.now(),
        source: 'draw',
      };
      setSessions((prev) => ({ ...prev, [charId]: [...(prev[charId] ?? []), attempt] }));
    },
    [charId],
  );

  const undoLast = useCallback(() => {
    setSessions((prev) => {
      const list = prev[charId] ?? [];
      if (list.length === 0) return prev;
      return { ...prev, [charId]: list.slice(0, -1) };
    });
    notify('已撤销最后一笔，该字的历史判断已随轨迹回退', 'info');
  }, [charId, notify]);

  const clearSession = useCallback(() => {
    setSessions((prev) => {
      const next = { ...prev };
      delete next[charId];
      return next;
    });
    notify(`已清空「${char.char}」的比划记录`, 'info');
  }, [charId, char.char, notify]);

  const loadSample = useCallback(
    (sampleId: string) => {
      const sample = char.samples.find((s) => s.id === sampleId);
      if (!sample) return;
      const loaded = buildSampleAttempts(char, sampleId, () => makeId('s'), Date.now());
      setSessions((prev) => ({ ...prev, [char.id]: loaded }));
      setViewMode('practice');
      setSingleStrokeId(null);
      notify(`已载入示例「${sample.title}」：可切换解释甲/乙整段重新核对`, 'ok');
    },
    [char, notify],
  );

  const loadPack = useCallback(() => {
    setSessions((prev) => {
      const next = { ...prev };
      for (const pack of CLASSROOM_PACK) {
        const c = getCharacter(pack.charId);
        next[c.id] = buildSampleAttempts(c, pack.sampleId, () => makeId('p'), Date.now());
      }
      return next;
    });
    setCharId('wang');
    setProfileId('A');
    setViewMode('practice');
    setSingleStrokeId(null);
    notify('课堂示例包已载入：王·收尾过早（甲即判过早）；再切到「从」看笔序可交换的甲乙对照', 'ok');
  }, [notify]);

  const requestReplay = useCallback((req: Omit<ReplayRequest, 'nonce'>) => {
    setReplay({ ...req, nonce: Date.now() + Math.random() });
  }, []);

  const handleSelectStroke = useCallback((id: string | null) => {
    if (id === null) {
      setViewMode('practice');
    } else {
      setViewMode('single');
      setSingleStrokeId(id);
    }
  }, []);

  const switchGroup = (groupId: string) => {
    const first = CHARACTERS.find((c) => c.groupId === groupId);
    if (first) {
      setCharId(first.id);
      setViewMode('practice');
      setSingleStrokeId(null);
    }
  };

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <span className="brand-seal">笔</span>
          <div>
            <h1>笔顺对照练字台</h1>
            <p>写字课 · 两种笔顺解释对照 · 字与笔道数据内置 · 本地运行</p>
          </div>
        </div>
        <div className="header-actions">
          <span className="local-badge">● 纯本地 · 不上传轨迹</span>
          <button className="btn primary export-btn" onClick={() => setExportOpen(true)}>
            ⬇ 导出练习稿 / 核对明细
          </button>
        </div>
      </header>

      <nav className="group-tabs" aria-label="练习分类">
        {GROUPS.map((g) => {
          const active = g.id === char.groupId;
          const count = CHARACTERS.filter((c) => c.groupId === g.id).length;
          return (
            <button
              key={g.id}
              className={`group-tab ${active ? 'active' : ''}`}
              onClick={() => switchGroup(g.id)}
              aria-pressed={active}
            >
              <span className="group-tab-name">{g.name} <em>{count} 字</em></span>
              <span className="group-tab-hint">{g.hint}</span>
            </button>
          );
        })}
      </nav>

      <div className="char-chips" role="tablist" aria-label="选择例字">
        {CHARACTERS.filter((c) => c.groupId === char.groupId).map((c) => (
          <button
            key={c.id}
            className={`char-chip ${c.id === charId ? 'active' : ''}`}
            onClick={() => {
              setCharId(c.id);
              setViewMode('practice');
              setSingleStrokeId(null);
            }}
          >
            <span className="chip-hanzi">{c.char}</span>
            <span className="chip-pinyin">{c.pinyin}</span>
            <span className="chip-title">{c.title.split(' · ')[1] ?? c.title}</span>
            {sessions[c.id]?.length ? <span className="chip-done">{sessions[c.id].length}</span> : null}
          </button>
        ))}
        <span className="group-current-hint">{group.hint}</span>
      </div>

      <main className="app-grid">
        <div className="board-column">
          <div className="char-hero">
            <div className="char-hero-main">
              <span className="hero-hanzi">{char.char}</span>
              <div>
                <h2>{char.title}</h2>
                <p>{char.focus}</p>
              </div>
            </div>
          </div>

          <GridBoard
            char={char}
            attempts={attempts}
            evalResult={evalActive}
            profile={char.profiles.find((p) => p.id === profileId)!}
            viewMode={viewMode}
            singleStrokeId={singleStrokeId}
            diagonals={diagonals}
            replay={replay}
            onRequestReplay={requestReplay}
            onAddAttempt={addAttempt}
            onSelectStroke={handleSelectStroke}
            onToggleDiagonals={() => setDiagonals((v) => !v)}
          />

          <SampleBar char={char} onLoadSample={loadSample} />
        </div>

        <aside className="side-column">
          <RulePanel
            char={char}
            profileId={profileId}
            evalResult={evalActive}
            evalA={evalA}
            evalB={evalB}
            onProfileChange={setProfileId}
            onInspectStroke={(id) => handleSelectStroke(id)}
          />
          <HistoryPanel
            char={char}
            attempts={attempts}
            evalActive={evalActive}
            evalA={evalA}
            evalB={evalB}
            profileId={profileId}
            onUndo={undoLast}
            onClear={clearSession}
            onReplay={requestReplay}
          />
        </aside>
      </main>

      <footer className="app-footer">
        笔顺对照练字台 · React + TypeScript 本地版 · 几何匹配 / 双规则核对 / 导出均在浏览器内完成 ·
        规定课堂示例：<b>王（收尾过早）</b> 与 <b>从（笔序可交换）</b>
      </footer>

      <ExportDialog
        open={exportOpen}
        sessions={sessions}
        onClose={() => setExportOpen(false)}
        onLoadPack={loadPack}
        notify={notify}
      />
      <ToastStack toasts={toasts} />
    </div>
  );
}
