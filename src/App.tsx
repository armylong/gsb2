import { useEffect, useMemo, useRef, useState } from 'react';
import {
  INSTRUMENTS,
  enharmonicKey,
  isOutOfRange,
  keyName,
  spell,
  spellingName,
  writtenFifths,
} from './music';
import { FlatMeasure, NoteData, PIECES, PieceData, flatNotes, flatten, tieChains } from './pieces';
import { buildExcerpt } from './export';
import { ScoreView } from './components/ScoreView';

function clonePiece(p: PieceData): PieceData {
  return JSON.parse(JSON.stringify(p)) as PieceData;
}

export default function App() {
  const [pieceId, setPieceId] = useState(PIECES[0].id);
  const [piece, setPiece] = useState<PieceData>(() => clonePiece(PIECES[0]));
  const [instId, setInstId] = useState('bb-clarinet');
  const [altKey, setAltKey] = useState<Record<number, boolean>>({});
  const [sel, setSel] = useState<{ m: number; n: number } | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [showNames, setShowNames] = useState(true);
  const [excerpt, setExcerpt] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const inst = INSTRUMENTS.find((i) => i.id === instId)!;
  const flat = useMemo(() => flatten(piece), [piece]);
  const chains = useMemo(() => tieChains(piece), [piece]);

  // 音符 id -> 两侧 SVG 元素,用于同步定位
  const noteRefs = useRef(new Map<string, Set<SVGGElement>>());
  const registerRef = (id: string, el: SVGGElement | null) => {
    const map = noteRefs.current;
    if (!el) return;
    if (!map.has(id)) map.set(id, new Set());
    map.get(id)!.add(el);
  };

  const selectedNote: NoteData | null =
    sel != null ? flat[sel.m]?.measure.notes[sel.n] ?? null : null;
  const selectedId = selectedNote?.id ?? null;
  const chainIds = useMemo(
    () => new Set(selectedId ? chains.get(selectedId) ?? [] : []),
    [chains, selectedId],
  );

  useEffect(() => {
    if (!selectedId) return;
    for (const el of noteRefs.current.get(selectedId) ?? []) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [selectedId]);

  const switchPiece = (id: string) => {
    const src = PIECES.find((p) => p.id === id)!;
    setPieceId(id);
    setPiece(clonePiece(src));
    setSel(null);
    setAnchor(null);
    setSelection(null);
    setExcerpt(null);
    setAltKey({});
    noteRefs.current.clear();
  };

  /** 分谱某段的调号(含同音异名切换) */
  const partFifths = (fm: FlatMeasure): number => {
    const base = writtenFifths(fm.keyFifths, inst);
    if (altKey[fm.sectionIndex]) return base > 0 ? base - 12 : base + 12;
    return base;
  };

  // ---- 编辑 ----
  const editNote = (fn: (n: NoteData) => void) => {
    if (!sel) return;
    const next = clonePiece(piece);
    let mi = 0;
    let target: NoteData | null = null;
    for (const sec of next.sections) {
      for (const m of sec.measures) {
        if (mi === sel.m) target = m.notes[sel.n];
        mi++;
      }
    }
    if (!target) return;
    fn(target);
    setPiece(next);
  };

  const shiftPitch = (delta: number) => editNote((n) => (n.midi += delta));
  const toggleTie = () =>
    editNote((n) => {
      n.tieToNext = !n.tieToNext || undefined;
    });
  const syncChain = () => {
    if (!selectedId || !selectedNote) return;
    const ids = chains.get(selectedId);
    if (!ids) return;
    const midi = selectedNote.midi;
    const next = clonePiece(piece);
    for (const fn2 of flatNotes(next)) {
      if (ids.includes(fn2.note.id)) fn2.note.midi = midi;
    }
    setPiece(next);
  };

  // ---- 选段 ----
  const onMeasureClick = (mIdx: number, shiftKey: boolean) => {
    setExcerpt(null);
    setCopied(false);
    if (shiftKey && anchor != null) {
      setSelection({ start: Math.min(anchor, mIdx), end: Math.max(anchor, mIdx) });
    } else {
      setAnchor(mIdx);
      setSelection({ start: mIdx, end: mIdx });
    }
  };

  // ---- 状态栏数据 ----
  const selInfo = useMemo(() => {
    if (!sel || !selectedNote) return null;
    const fm = flat[sel.m];
    const sounding = spellingName(spell(selectedNote.midi, fm.keyFifths));
    const written = spellingName(spell(selectedNote.midi + inst.transpose, partFifths(fm)));
    const chain = chains.get(selectedNote.id);
    const chainDetail = chain
      ? chain.map((id) => {
          const fn2 = flatNotes(piece).find((f) => f.note.id === id)!;
          return { id, m: fn2.measureIndex + 1, midi: fn2.note.midi };
        })
      : null;
    const mismatch = chainDetail ? new Set(chainDetail.map((c) => c.midi)).size > 1 : false;
    const oor = isOutOfRange(selectedNote.midi + inst.transpose, inst);
    return { sounding, written, measure: sel.m + 1, chainDetail, mismatch, oor };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, selectedNote, flat, inst, altKey, chains, piece]);

  const totalOutOfRange = useMemo(() => {
    let count = 0;
    for (const fn2 of flatNotes(piece)) {
      if (isOutOfRange(fn2.note.midi + inst.transpose, inst)) count++;
    }
    return count;
  }, [piece, inst]);

  // 有同音异名写法的段(按当前乐器)
  const altSections = piece.sections
    .map((sec, i) => ({ i, base: writtenFifths(sec.keyFifths, inst) }))
    .filter(({ base }) => enharmonicKey(base) != null);

  return (
    <div className="app">
      <header>
        <h1>移调对谱</h1>
        <label>
          曲目
          <select value={pieceId} onChange={(e) => switchPiece(e.target.value)}>
            {PIECES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          分谱乐器
          <select
            value={instId}
            onChange={(e) => {
              setInstId(e.target.value);
              setAltKey({});
            }}
          >
            {INSTRUMENTS.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
        </label>
        {altSections.map(({ i, base }) => {
          const shown = altKey[i] ? (base > 0 ? base - 12 : base + 12) : base;
          return (
            <button
              key={i}
              className="alt-key"
              title="两种写法实际音高相同,仅拼写不同"
              onClick={() => setAltKey((s) => ({ ...s, [i]: !s[i] }))}
            >
              第{i + 1}段分谱调号:{keyName(shown)} ⇄ 切换写法
            </button>
          );
        })}
        <label className="chk">
          <input
            type="checkbox"
            checked={showNames}
            onChange={(e) => setShowNames(e.target.checked)}
          />
          显示音名
        </label>
        {totalOutOfRange > 0 && (
          <span className="oor-badge">⚠ {totalOutOfRange} 个音超出 {inst.name} 音域</span>
        )}
      </header>

      <p className="desc">{piece.description}</p>

      <div className="toolbar">
        <span>编辑选中音:</span>
        <button disabled={!sel} onClick={() => shiftPitch(-1)}>
          −半音
        </button>
        <button disabled={!sel} onClick={() => shiftPitch(1)}>
          +半音
        </button>
        <button disabled={!sel} onClick={() => shiftPitch(-12)}>
          −八度
        </button>
        <button disabled={!sel} onClick={() => shiftPitch(12)}>
          +八度
        </button>
        <button disabled={!sel} onClick={toggleTie}>
          连音开关
        </button>
        <button disabled={!sel || chainIds.size === 0} onClick={syncChain} title="把连音链上所有音改为选中音的音高">
          同步连音链音高
        </button>
        <span className="sep" />
        <button
          disabled={!selection}
          onClick={() => {
            if (!selection) return;
            setExcerpt(buildExcerpt(piece, flat, selection.start, selection.end, inst, altKey));
            setCopied(false);
          }}
        >
          抄出选段
        </button>
        {selection && (
          <span className="sel-info">
            已选第 {selection.start + 1}–{selection.end + 1} 小节(点小节号选择,Shift+点扩展)
          </span>
        )}
        {!selection && <span className="sel-info">点小节号选择要抄出的小节</span>}
      </div>

      {selInfo && (
        <div className="status">
          第 {selInfo.measure} 小节 · 实际音 <b>{selInfo.sounding}</b> · {inst.name}记谱{' '}
          <b>{selInfo.written}</b>
          {selInfo.oor && <span className="warn"> ⚠ 超出该乐器音域</span>}
          {selInfo.chainDetail && (
            <span className={selInfo.mismatch ? 'warn' : 'chain'}>
              {' '}
              · 连音链牵动 {selInfo.chainDetail.length} 音(小节:
              {selInfo.chainDetail.map((c) => c.m).join(', ')})
              {selInfo.mismatch && ' — 链上音高不一致!'}
            </span>
          )}
        </div>
      )}

      <div className="panes">
        <ScoreView
          title="原谱(实际音高)"
          piece={piece}
          flat={flat}
          fifthsOf={(fm) => fm.keyFifths}
          transpose={0}
          inst={null}
          showNames={showNames}
          selectedId={selectedId}
          chainIds={chainIds}
          selection={selection}
          onSelectNote={(m, n) => setSel({ m, n })}
          onMeasureClick={onMeasureClick}
          registerRef={registerRef}
        />
        <ScoreView
          title={`分谱(${inst.name}记谱)`}
          piece={piece}
          flat={flat}
          fifthsOf={partFifths}
          transpose={inst.transpose}
          inst={inst}
          showNames={showNames}
          selectedId={selectedId}
          chainIds={chainIds}
          selection={selection}
          onSelectNote={(m, n) => setSel({ m, n })}
          onMeasureClick={onMeasureClick}
          registerRef={registerRef}
        />
      </div>

      {excerpt && (
        <div className="excerpt">
          <div className="excerpt-head">
            <b>选段文本</b>
            <button
              onClick={() => {
                navigator.clipboard?.writeText(excerpt).then(() => setCopied(true));
              }}
            >
              {copied ? '已复制 ✓' : '复制到剪贴板'}
            </button>
            <button onClick={() => setExcerpt(null)}>关闭</button>
          </div>
          <pre>{excerpt}</pre>
        </div>
      )}
    </div>
  );
}
