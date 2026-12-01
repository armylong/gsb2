import { useMemo, useState } from 'react'
import {
  Beat,
  Fingering,
  Position,
  SavedPlan,
  Tuning,
  defaultTuning,
  exampleBeats,
  pitchName,
} from './lib/model'
import {
  BeatValidation,
  SolveOutput,
  candidateFingerings,
  fingeringKey,
  positionsForPitch,
  reservedFrom,
  solve,
  spanOf,
  transitionCost,
  validateChoices,
} from './lib/solver'
import { playChord, playPitch, playSequence } from './lib/audio'
import { Fretboard, Marker } from './components/Fretboard'

function syncLen<T>(arr: T[], len: number, fill: () => T): T[] {
  const next = arr.slice(0, len)
  while (next.length < len) next.push(fill())
  return next
}

function posText(f: Fingering | null): string {
  if (!f) return '（未选）'
  return f.assignments.map((a) => `${pitchName(a.pitch)}=${a.string + 1}弦${a.fret}品`).join('  ')
}

export default function App() {
  const [tuning, setTuning] = useState<Tuning>(defaultTuning)
  const [maxSpan, setMaxSpan] = useState(3)
  const [beats, setBeats] = useState<Beat[]>(exampleBeats)
  const [sel, setSel] = useState(0)
  const [explorerPitch, setExplorerPitch] = useState(69)
  const [selectedPos, setSelectedPos] = useState<Position | null>(null)
  const [locks, setLocks] = useState<(Fingering | null)[]>(() => exampleBeats.map(() => null))
  const [draft, setDraft] = useState<(Fingering | null)[]>(() => exampleBeats.map(() => null))
  const [result, setResult] = useState<SolveOutput | null>(null)
  const [planA, setPlanA] = useState<SavedPlan | null>(null)
  const [planB, setPlanB] = useState<SavedPlan | null>(null)
  const [planView, setPlanView] = useState<'compare' | 'A' | 'B'>('compare')
  const [preview, setPreview] = useState<Fingering | null>(null)
  const [exportSrc, setExportSrc] = useState<'draft' | 'A' | 'B'>('draft')

  // ---------- 派生数据 ----------

  const explorerPositions = useMemo(() => positionsForPitch(tuning, explorerPitch), [tuning, explorerPitch])

  const { reserved, candidates } = useMemo(() => {
    const prev = sel > 0 ? draft[sel - 1] : null
    const r = prev ? reservedFrom(beats[sel - 1], prev) : new Set<number>()
    return { reserved: r, candidates: candidateFingerings(tuning, beats[sel] ?? { notes: [] }, r, maxSpan) }
  }, [tuning, beats, sel, draft, maxSpan])

  const heldFromPrev = useMemo(() => {
    const prev = sel > 0 ? draft[sel - 1] : null
    if (!prev || sel === 0) return []
    return prev.assignments.filter((a) => beats[sel - 1].notes[a.noteIndex]?.sustain)
  }, [beats, sel, draft])

  const markers: Marker[] = useMemo(() => {
    const ms: Marker[] = explorerPositions.map((p) => ({
      ...p,
      kind:
        selectedPos && p.string === selectedPos.string && p.fret === selectedPos.fret
          ? 'selected'
          : 'available',
    }))
    const shown = preview ?? draft[sel]
    if (shown) {
      for (const a of shown.assignments) {
        ms.push({ string: a.string, fret: a.fret, kind: 'candidate', label: pitchName(a.pitch) })
      }
    }
    for (const a of heldFromPrev) {
      ms.push({ string: a.string, fret: a.fret, kind: 'held', label: '延' })
    }
    return ms
  }, [explorerPositions, selectedPos, preview, draft, sel, heldFromPrev])

  const draftValidation = useMemo(
    () => validateChoices(tuning, beats, maxSpan, draft),
    [tuning, beats, maxSpan, draft],
  )
  const validationA = useMemo(
    () => (planA ? validateChoices(tuning, beats, maxSpan, planA.choices) : null),
    [tuning, beats, maxSpan, planA],
  )
  const validationB = useMemo(
    () => (planB ? validateChoices(tuning, beats, maxSpan, planB.choices) : null),
    [tuning, beats, maxSpan, planB],
  )

  // ---------- 编辑操作 ----------

  function updateBeats(next: Beat[]) {
    setBeats(next)
    setLocks((p) => syncLen(p, next.length, () => null))
    setDraft((p) => syncLen(p, next.length, () => null))
    setResult(null)
    setPreview(null)
    setSel((s) => Math.min(s, Math.max(0, next.length - 1)))
  }

  function setNotePitch(bi: number, ni: number, pitch: number) {
    updateBeats(
      beats.map((b, i) =>
        i === bi ? { notes: b.notes.map((n, j) => (j === ni ? { ...n, pitch } : n)) } : b,
      ),
    )
  }

  function toggleSustain(bi: number, ni: number) {
    updateBeats(
      beats.map((b, i) =>
        i === bi ? { notes: b.notes.map((n, j) => (j === ni ? { ...n, sustain: !n.sustain } : n)) } : b,
      ),
    )
  }

  function addNote(bi: number) {
    updateBeats(
      beats.map((b, i) =>
        i === bi && b.notes.length < 3
          ? { notes: [...b.notes, { pitch: 69, sustain: false }] }
          : b,
      ),
    )
  }

  function removeNote(bi: number, ni: number) {
    updateBeats(
      beats.map((b, i) => (i === bi ? { notes: b.notes.filter((_, j) => j !== ni) } : b)).filter(
        (b) => b.notes.length > 0,
      ),
    )
  }

  function addBeat() {
    updateBeats([...beats, { notes: [{ pitch: 69, sustain: false }] }])
  }

  function removeBeat(bi: number) {
    if (beats.length <= 1) return
    updateBeats(beats.filter((_, i) => i !== bi))
  }

  function setString(idx: number, patch: Partial<Tuning['strings'][number]>) {
    setTuning((t) => ({
      strings: t.strings.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    }))
    setResult(null)
    setSelectedPos(null)
  }

  function chooseCandidate(f: Fingering) {
    setDraft((d) => d.map((x, i) => (i === sel ? f : x)))
    setPreview(f)
  }

  function toggleLock() {
    const cur = draft[sel]
    if (!cur) return
    setLocks((ls) =>
      ls.map((l, i) => (i === sel ? (l && fingeringKey(l) === fingeringKey(cur) ? null : cur) : l)),
    )
    setResult(null)
  }

  function runSolve() {
    setResult(solve({ tuning, beats, maxSpan, locks, topK: 3 }))
  }

  function savePlan(which: 'A' | 'B', choices: (Fingering | null)[]) {
    const plan: SavedPlan = {
      name: `方案${which}`,
      choices: choices.map((c) => (c ? { assignments: c.assignments.map((a) => ({ ...a })) } : null)),
      tuning: { strings: tuning.strings.map((s) => ({ ...s })) },
    }
    if (which === 'A') setPlanA(plan)
    else setPlanB(plan)
  }

  function reuseLegal(plan: SavedPlan, validation: BeatValidation[]) {
    setDraft((d) =>
      syncLen(d, beats.length, () => null).map((_, i) =>
        validation[i]?.ok ? plan.choices[i] ?? null : null,
      ),
    )
  }

  // ---------- 导出 ----------

  function buildExport(): string {
    const src =
      exportSrc === 'A' ? planA?.choices ?? null : exportSrc === 'B' ? planB?.choices ?? null : draft
    const label = exportSrc === 'draft' ? '草稿' : `方案${exportSrc}`
    if (!src) return `${label} 尚未保存`
    const val = validateChoices(tuning, beats, maxSpan, src)
    const lines: string[] = []
    lines.push(`# 逐拍弦位表（${label}）`)
    lines.push(
      `调弦: ${tuning.strings
        .map((s, i) => `${i + 1}弦=${pitchName(s.open)}(${s.minFret}-${s.maxFret}品)`)
        .join('  ')}   手跨≤${maxSpan}品(空弦不占跨度)`,
    )
    lines.push('')
    src.forEach((f, i) => {
      const notes = beats[i].notes.map((n) => pitchName(n.pitch) + (n.sustain ? '(延)' : '')).join('+')
      const held =
        i > 0 && src[i - 1]
          ? [...reservedFrom(beats[i - 1], src[i - 1]!)].map((s) => `${s + 1}弦延续`).join(',')
          : ''
      const status = val[i].ok ? 'OK' : `✗ ${val[i].reasons.join('；')}`
      lines.push(
        `第${i + 1}拍 | ${notes} | ${posText(f)}${held ? ` | ${held}` : ''} | ${status}`,
      )
      if (i > 0 && src[i - 1] && f) {
        const c = transitionCost(src[i - 1], f)
        lines.push(`   ↳ 过渡: 移手${c.move}品, 换弦${c.stringChanges}根`)
      }
    })
    return lines.join('\n')
  }

  // ---------- 渲染 ----------

  const lockedNow = locks[sel] && draft[sel] && fingeringKey(locks[sel]!) === fingeringKey(draft[sel]!)

  return (
    <div>
      <h1>指板试排 · 虚构四弦乐器</h1>
      <p className="subtitle">
        给短音列试排按弦位置：看同一音的所有可按处、给同拍多音找不冲突的按法、锁住满意的拍再排全曲、暂存两种方案对照。
      </p>

      <div className="grid2">
        <div>
          <TuningSection
            tuning={tuning}
            setString={setString}
            maxSpan={maxSpan}
            setMaxSpan={(v) => {
              setMaxSpan(v)
              setResult(null)
            }}
            hasPlans={!!(planA || planB)}
          />
          <ExplorerSection
            pitch={explorerPitch}
            setPitch={(p) => {
              setExplorerPitch(p)
              setSelectedPos(null)
            }}
            positions={explorerPositions}
            selectedPos={selectedPos}
            setSelectedPos={setSelectedPos}
            tuning={tuning}
          />
          <BeatsSection
            beats={beats}
            sel={sel}
            setSel={(i) => {
              setSel(i)
              setPreview(null)
            }}
            locks={locks}
            draft={draft}
            draftValidation={draftValidation}
            highlightPitch={selectedPos ? explorerPitch : null}
            setNotePitch={setNotePitch}
            toggleSustain={toggleSustain}
            addNote={addNote}
            removeNote={removeNote}
            addBeat={addBeat}
            removeBeat={removeBeat}
            loadExample={() => updateBeats(exampleBeats.map((b) => ({ notes: b.notes.map((n) => ({ ...n })) })))}
          />
        </div>

        <div>
          <section className="card">
            <h2>指板</h2>
            <Fretboard tuning={tuning} markers={markers} />
            <p className="legend">
              <span><span className="dot" style={{ background: '#fff', border: '2px solid #94a3b8' }} />可查位置</span>
              <span><span className="dot" style={{ background: '#2563eb' }} />选中位置</span>
              <span><span className="dot" style={{ background: '#dc2626' }} />本拍按法</span>
              <span><span className="dot" style={{ background: '#fff7ed', border: '2px dashed #f59e0b' }} />延续音占用</span>
            </p>
          </section>

          <CandidateSection
            sel={sel}
            beat={beats[sel]}
            candidates={candidates}
            reserved={reserved}
            draft={draft}
            locks={locks}
            preview={preview}
            setPreview={setPreview}
            chooseCandidate={chooseCandidate}
            toggleLock={toggleLock}
            lockedNow={!!lockedNow}
            prevChoice={sel > 0 ? draft[sel - 1] : null}
          />

          <SolveSection
            result={result}
            runSolve={runSolve}
            locks={locks}
            clearLocks={() => {
              setLocks(locks.map(() => null))
              setResult(null)
            }}
            adopt={(choices) => setDraft(choices.map((c) => c))}
            savePlan={savePlan}
          />
        </div>
      </div>

      <PlansSection
        beats={beats}
        planA={planA}
        planB={planB}
        validationA={validationA}
        validationB={validationB}
        planView={planView}
        setPlanView={setPlanView}
        reuseLegal={reuseLegal}
        tuning={tuning}
      />

      <section className="card">
        <h2>导出逐拍弦位表</h2>
        <div className="row" style={{ marginBottom: 8 }}>
          <label>
            来源：
            <select value={exportSrc} onChange={(e) => setExportSrc(e.target.value as 'draft' | 'A' | 'B')}>
              <option value="draft">草稿</option>
              <option value="A" disabled={!planA}>方案A</option>
              <option value="B" disabled={!planB}>方案B</option>
            </select>
          </label>
          <button onClick={() => navigator.clipboard?.writeText(buildExport())}>复制到剪贴板</button>
          <button
            onClick={() =>
              playSequence(
                (exportSrc === 'A' ? planA?.choices : exportSrc === 'B' ? planB?.choices : draft)?.map(
                  (f) => f?.assignments.map((a) => a.pitch) ?? [],
                ) ?? [],
              )
            }
          >
            ▶ 按拍试听(简单音高提示)
          </button>
        </div>
        <textarea className="export" readOnly value={buildExport()} />
      </section>
    </div>
  )
}

// ================= 子区块 =================

function TuningSection({
  tuning,
  setString,
  maxSpan,
  setMaxSpan,
  hasPlans,
}: {
  tuning: Tuning
  setString: (idx: number, patch: Partial<Tuning['strings'][number]>) => void
  maxSpan: number
  setMaxSpan: (v: number) => void
  hasPlans: boolean
}) {
  return (
    <section className="card">
      <h2>1. 乐器设定</h2>
      <table>
        <thead>
          <tr>
            <th>弦</th>
            <th>空弦音(MIDI)</th>
            <th>音名</th>
            <th>有效品</th>
            <th>试听</th>
          </tr>
        </thead>
        <tbody>
          {tuning.strings.map((s, i) => (
            <tr key={i}>
              <td>{i + 1}弦</td>
              <td>
                <input
                  type="number"
                  value={s.open}
                  onChange={(e) => setString(i, { open: Number(e.target.value) })}
                />
              </td>
              <td>{pitchName(s.open)}</td>
              <td>
                <input
                  type="number"
                  style={{ width: 48 }}
                  value={s.minFret}
                  onChange={(e) => setString(i, { minFret: Number(e.target.value) })}
                />{' '}
                ~{' '}
                <input
                  type="number"
                  style={{ width: 48 }}
                  value={s.maxFret}
                  onChange={(e) => setString(i, { maxFret: Number(e.target.value) })}
                />
              </td>
              <td>
                <button onClick={() => playPitch(s.open)}>♪</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="row" style={{ marginTop: 8 }}>
        <label>
          手最多跨{' '}
          <input
            type="number"
            style={{ width: 48 }}
            min={1}
            max={7}
            value={maxSpan}
            onChange={(e) => setMaxSpan(Number(e.target.value))}
          />{' '}
          品
        </label>
        <span className="hint">空弦不占按指跨度；改调弦后已存方案会保留并重新校验。</span>
      </p>
      {hasPlans && <p className="hint">⚠ 已存方案按保存时的调弦快照对照，下方方案区会标出改调后弹不出的按法。</p>}
    </section>
  )
}

function ExplorerSection({
  pitch,
  setPitch,
  positions,
  selectedPos,
  setSelectedPos,
  tuning,
}: {
  pitch: number
  setPitch: (p: number) => void
  positions: Position[]
  selectedPos: Position | null
  setSelectedPos: (p: Position | null) => void
  tuning: Tuning
}) {
  return (
    <section className="card">
      <h2>2. 音高试排（这个音在哪按）</h2>
      <div className="row">
        <label>
          音高(MIDI){' '}
          <input type="number" value={pitch} onChange={(e) => setPitch(Number(e.target.value))} />
        </label>
        <strong>{pitchName(pitch)}</strong>
        <button onClick={() => playPitch(pitch)}>♪ 试听</button>
      </div>
      {positions.length === 0 ? (
        <p className="hint">当前调弦与品格范围内按不出这个音。</p>
      ) : (
        <p className="row" style={{ marginTop: 8 }}>
          {positions.map((p) => (
            <button
              key={`${p.string}-${p.fret}`}
              className={selectedPos && selectedPos.string === p.string && selectedPos.fret === p.fret ? 'primary' : ''}
              onClick={() => {
                setSelectedPos(p)
                playPitch(tuning.strings[p.string].open + p.fret)
              }}
            >
              {p.string + 1}弦{p.fret}品{p.fret === 0 ? '(空弦)' : ''}
            </button>
          ))}
        </p>
      )}
      <p className="hint">选中位置后，右侧指板与左侧音列表里同音高的音会一起亮出。</p>
    </section>
  )
}

function BeatsSection({
  beats,
  sel,
  setSel,
  locks,
  draft,
  draftValidation,
  highlightPitch,
  setNotePitch,
  toggleSustain,
  addNote,
  removeNote,
  addBeat,
  removeBeat,
  loadExample,
}: {
  beats: Beat[]
  sel: number
  setSel: (i: number) => void
  locks: (Fingering | null)[]
  draft: (Fingering | null)[]
  draftValidation: BeatValidation[]
  highlightPitch: number | null
  setNotePitch: (bi: number, ni: number, pitch: number) => void
  toggleSustain: (bi: number, ni: number) => void
  addNote: (bi: number) => void
  removeNote: (bi: number, ni: number) => void
  addBeat: () => void
  removeBeat: (bi: number) => void
  loadExample: () => void
}) {
  return (
    <section className="card">
      <h2>3. 音列（按拍编辑，同拍 1~3 个音）</h2>
      {beats.map((b, bi) => (
        <div key={bi} className={`beat-row ${bi === sel ? 'selected' : ''}`} onClick={() => setSel(bi)}>
          <div className="row">
            <strong>第{bi + 1}拍</strong>
            {locks[bi] && <span className="locked-tag">🔒已锁定</span>}
            {draft[bi] && !draftValidation[bi]?.ok && <span className="badge bad">按法失效</span>}
            <span style={{ flex: 1 }} />
            <button
              onClick={(e) => {
                e.stopPropagation()
                playChord(b.notes.map((n) => n.pitch))
              }}
            >
              ♪
            </button>
            <button
              disabled={b.notes.length >= 3}
              onClick={(e) => {
                e.stopPropagation()
                addNote(bi)
              }}
            >
              +音
            </button>
            <button
              className="danger"
              disabled={beats.length <= 1}
              onClick={(e) => {
                e.stopPropagation()
                removeBeat(bi)
              }}
            >
              删拍
            </button>
          </div>
          <div className="row" style={{ marginTop: 4 }}>
            {b.notes.map((n, ni) => (
              <span
                key={ni}
                className={`note-chip ${highlightPitch === n.pitch ? 'hit' : ''} ${n.sustain ? 'sustain' : ''}`}
                onClick={(e) => e.stopPropagation()}
              >
                <input
                  type="number"
                  style={{ width: 56 }}
                  value={n.pitch}
                  onChange={(e) => setNotePitch(bi, ni, Number(e.target.value))}
                />{' '}
                {pitchName(n.pitch)}
                <label style={{ marginLeft: 6 }}>
                  <input type="checkbox" checked={n.sustain} onChange={() => toggleSustain(bi, ni)} /> 延续
                </label>
                <button
                  className="danger"
                  style={{ marginLeft: 6, padding: '0 6px' }}
                  onClick={() => removeNote(bi, ni)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          {draft[bi] && (
            <div className="hint" style={{ marginTop: 2 }}>
              草稿：{posText(draft[bi])}
            </div>
          )}
        </div>
      ))}
      <div className="row">
        <button onClick={addBeat}>+ 加一拍</button>
        <button onClick={loadExample}>载入示例音列</button>
        <span className="hint">示例含：第2拍 F#5 延续到第3拍；A4 可在 2弦7品 / 3弦空弦 两处按出。</span>
      </div>
    </section>
  )
}

function CandidateSection({
  sel,
  beat,
  candidates,
  reserved,
  draft,
  locks,
  preview,
  setPreview,
  chooseCandidate,
  toggleLock,
  lockedNow,
  prevChoice,
}: {
  sel: number
  beat: Beat
  candidates: Fingering[]
  reserved: Set<number>
  draft: (Fingering | null)[]
  locks: (Fingering | null)[]
  preview: Fingering | null
  setPreview: (f: Fingering | null) => void
  chooseCandidate: (f: Fingering) => void
  toggleLock: () => void
  lockedNow: boolean
  prevChoice: Fingering | null
}) {
  return (
    <section className="card">
      <h2>4. 第{sel + 1}拍的可选按法（{candidates.length} 种）</h2>
      {reserved.size > 0 && (
        <p className="hint">上一拍延续音占用：{[...reserved].map((s) => `${s + 1}弦`).join('、')}，本拍不能再用。</p>
      )}
      {candidates.length === 0 && (
        <p className="conflict">
          本拍无合法按法：音超出品格范围、弦被延续音占用，或同拍音挤不进手跨限制。请改音列、调弦或手跨。
        </p>
      )}
      <div style={{ maxHeight: 260, overflowY: 'auto' }}>
        {candidates.map((f) => {
          const key = fingeringKey(f)
          const chosen = draft[sel] && fingeringKey(draft[sel]!) === key
          const isLocked = locks[sel] && fingeringKey(locks[sel]!) === key
          const cost = prevChoice ? transitionCost(prevChoice, f) : null
          return (
            <div
              key={key}
              className={`cand-row ${preview && fingeringKey(preview) === key ? 'preview' : ''} ${chosen ? 'chosen' : ''}`}
              onMouseEnter={() => setPreview(f)}
              onClick={() => chooseCandidate(f)}
            >
              {posText(f)}
              <span className="hint">
                {'　'}跨度{spanOf(f)}品
                {cost ? `；距上拍 移手${cost.move}品/换弦${cost.stringChanges}根` : ''}
              </span>
              {chosen && <span className="badge ok">已选</span>}
              {isLocked && <span className="badge lock">🔒</span>}
            </div>
          )
        })}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" disabled={!draft[sel]} onClick={toggleLock}>
          {lockedNow ? '解锁本拍' : '🔒 锁定本拍当前按法'}
        </button>
        <span className="hint">先点上面一种按法选入草稿，再锁定；锁定后求解必须满足它。</span>
      </div>
    </section>
  )
}

function SolveSection({
  result,
  runSolve,
  locks,
  clearLocks,
  adopt,
  savePlan,
}: {
  result: SolveOutput | null
  runSolve: () => void
  locks: (Fingering | null)[]
  clearLocks: () => void
  adopt: (choices: Fingering[]) => void
  savePlan: (which: 'A' | 'B', choices: (Fingering | null)[]) => void
}) {
  const lockedCount = locks.filter(Boolean).length
  return (
    <section className="card">
      <h2>5. 顺手排法（按移手距离 + 换弦多少排序）</h2>
      <div className="row">
        <button className="primary" onClick={runSolve}>
          生成排法
        </button>
        <span className="hint">当前锁定 {lockedCount} 拍</span>
        {lockedCount > 0 && <button onClick={clearLocks}>清除全部锁定</button>}
      </div>
      {result?.conflict && (
        <div className="conflict" style={{ marginTop: 8 }}>
          <strong>锁的条件满足不了，受牵制的拍：</strong>
          <ul style={{ margin: '6px 0' }}>
            {result.conflict.impossibleBeats.map((i) => (
              <li key={`imp-${i}`}>
                第{i + 1}拍：{locks[i] ? '锁定的按法本身已不合法（调弦/音列/手跨变了）' : '本身就无合法按法'}
              </li>
            ))}
            {result.conflict.segments.map(([i, j]) => (
              <li key={`seg-${i}-${j}`}>
                第{i + 1}拍 ↔ 第{j + 1}拍：两个锁定按法之间找不到走得通的过渡
              </li>
            ))}
          </ul>
          <span className="hint">请解开或改换这些拍的锁定，再重新生成。</span>
        </div>
      )}
      {result?.plans.map((p, idx) => (
        <div key={idx} className="cand-row" style={{ marginTop: 8 }}>
          <div className="row">
            <strong>
              排法{idx + 1}（总代价 {p.totalCost}）
            </strong>
            <span className="hint">
              移手共{p.costs.reduce((s, c) => s + c.move, 0)}品 · 换弦共
              {p.costs.reduce((s, c) => s + c.stringChanges, 0)}根
            </span>
            <span style={{ flex: 1 }} />
            <button onClick={() => adopt(p.choices)}>采用为草稿</button>
            <button onClick={() => savePlan('A', p.choices)}>存为方案A</button>
            <button onClick={() => savePlan('B', p.choices)}>存为方案B</button>
          </div>
          <div className="hint" style={{ marginTop: 4 }}>
            {p.choices.map((f, i) => (
              <div key={i}>
                第{i + 1}拍：{posText(f)}
                {i > 0 && `　(移手${p.costs[i - 1].move}品/换弦${p.costs[i - 1].stringChanges}根)`}
              </div>
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}

function PlansSection({
  beats,
  planA,
  planB,
  validationA,
  validationB,
  planView,
  setPlanView,
  reuseLegal,
  tuning,
}: {
  beats: Beat[]
  planA: SavedPlan | null
  planB: SavedPlan | null
  validationA: BeatValidation[] | null
  validationB: BeatValidation[] | null
  planView: 'compare' | 'A' | 'B'
  setPlanView: (v: 'compare' | 'A' | 'B') => void
  reuseLegal: (plan: SavedPlan, validation: BeatValidation[]) => void
  tuning: Tuning
}) {
  const single = planView === 'A' ? planA : planView === 'B' ? planB : null
  const singleVal = planView === 'A' ? validationA : planView === 'B' ? validationB : null

  return (
    <section className="card">
      <h2>6. 方案暂存与对照</h2>
      <div className="row" style={{ marginBottom: 8 }}>
        <button className={planView === 'compare' ? 'primary' : ''} onClick={() => setPlanView('compare')}>
          A/B 按拍比较
        </button>
        <button className={planView === 'A' ? 'primary' : ''} disabled={!planA} onClick={() => setPlanView('A')}>
          只看方案A过程
        </button>
        <button className={planView === 'B' ? 'primary' : ''} disabled={!planB} onClick={() => setPlanView('B')}>
          只看方案B过程
        </button>
      </div>

      {planView === 'compare' && (
        <table>
          <thead>
            <tr>
              <th>拍</th>
              <th>音</th>
              <th>方案A{planA ? '' : '（未存）'}</th>
              <th>方案B{planB ? '' : '（未存）'}</th>
            </tr>
          </thead>
          <tbody>
            {beats.map((b, i) => (
              <tr key={i}>
                <td>第{i + 1}拍</td>
                <td>{b.notes.map((n) => pitchName(n.pitch) + (n.sustain ? '(延)' : '')).join('+')}</td>
                <td>
                  {planA ? (
                    <>
                      {posText(planA.choices[i] ?? null)}
                      {validationA &&
                        (validationA[i]?.ok ? (
                          <span className="badge ok">可沿用</span>
                        ) : (
                          <span className="badge bad" title={validationA[i]?.reasons.join('；')}>
                            弹不出
                          </span>
                        ))}
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  {planB ? (
                    <>
                      {posText(planB.choices[i] ?? null)}
                      {validationB &&
                        (validationB[i]?.ok ? (
                          <span className="badge ok">可沿用</span>
                        ) : (
                          <span className="badge bad" title={validationB[i]?.reasons.join('；')}>
                            弹不出
                          </span>
                        ))}
                    </>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {planView !== 'compare' && single && singleVal && (
        <div>
          <p className="hint">
            保存时调弦：
            {single.tuning.strings.map((s, i) => `${i + 1}弦=${pitchName(s.open)}`).join(' ')}
            {single.tuning.strings.some((s, i) => s.open !== tuning.strings[i]?.open) &&
              '（与当前调弦不同，已按当前调弦复验）'}
          </p>
          <table>
            <thead>
              <tr>
                <th>拍</th>
                <th>按法</th>
                <th>状态</th>
                <th>与上一拍过渡</th>
              </tr>
            </thead>
            <tbody>
              {beats.map((_, i) => {
                const f = single.choices[i] ?? null
                const prev = i > 0 ? single.choices[i - 1] ?? null : null
                const cost = prev && f ? transitionCost(prev, f) : null
                return (
                  <tr key={i}>
                    <td>第{i + 1}拍</td>
                    <td>{posText(f)}</td>
                    <td>
                      {singleVal[i]?.ok ? (
                        <span className="badge ok">合法</span>
                      ) : (
                        <span className="badge bad">{singleVal[i]?.reasons.join('；')}</span>
                      )}
                    </td>
                    <td>{cost ? `移手${cost.move}品，换弦${cost.stringChanges}根` : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 8 }}>
            <button onClick={() => reuseLegal(single, singleVal)}>把合法按法沿用回草稿</button>
            <button
              onClick={() =>
                playSequence(single.choices.map((f) => f?.assignments.map((a) => a.pitch) ?? []))
              }
            >
              ▶ 试听本方案
            </button>
          </div>
        </div>
      )}
      {planView !== 'compare' && !single && <p className="hint">该方案还没保存。</p>}
    </section>
  )
}
