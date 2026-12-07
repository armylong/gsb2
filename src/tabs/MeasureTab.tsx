import { useEffect, useState } from 'react';
import {
  Attempt, MICS, Question, QUESTIONS, ZeroSession,
  alignedDiv, divH, finalOf, fmtH, fmtSignedH, micById, quantize,
  randomQuestion, randomZeroDiv, rawOf, sleeveOf, specLine, uid, zeroErrorH,
} from '../model';
import MicrometerView from '../MicrometerView';
import Breakdown from '../Breakdown';

interface Props {
  zeros: Record<string, ZeroSession>;
  applyZero: (micId: string, zr: number, source: string) => ZeroSession;
  addAttempt: (a: Attempt) => void;
  goto: (tab: string) => void;
}

interface PartFb { part: string; ok: boolean; text: string }

export default function MeasureTab({ zeros, applyZero, addAttempt, goto }: Props) {
  const [qid, setQid] = useState(QUESTIONS[0].id);
  const [sample, setSample] = useState({ label: QUESTIONS[0].label, trueH: QUESTIONS[0].trueH });
  const [micId, setMicId] = useState(QUESTIONS[0].micId);
  const [snap, setSnap] = useState<ZeroSession | null>(null);
  const [step, setStep] = useState<'read' | 'correct' | 'done'>('read');
  const [sleeveSel, setSleeveSel] = useState(0);
  const [thimbleIn, setThimbleIn] = useState('');
  const [finalIn, setFinalIn] = useState('');
  const [rawFb, setRawFb] = useState<PartFb[] | null>(null);
  const [finalFb, setFinalFb] = useState<{ ok: boolean; text: string } | null>(null);
  const [saved, setSaved] = useState(false);

  const spec = micById(micId);
  const dH = divH(spec);
  const posH = quantize(spec, sample.trueH);
  const zr = snap?.zr ?? 0;
  const rotation = Math.round(posH / dH) + zr;

  const cSleeve = sleeveOf(posH);
  const cThimble = alignedDiv(spec, posH, zr);
  const e = zeroErrorH(spec, zr);
  const raw = rawOf(spec, posH, zr);
  const cFinal = finalOf(spec, posH, zr);

  const resetFlow = () => {
    setStep('read');
    setSleeveSel(0);
    setThimbleIn('');
    setFinalIn('');
    setRawFb(null);
    setFinalFb(null);
    setSaved(false);
  };

  const startQuestion = (q: Question) => {
    const zs = applyZero(q.micId, q.zr, `题目「${q.label}」设定`);
    setQid(q.id);
    setSample({ label: q.label, trueH: q.trueH });
    setMicId(q.micId);
    setSnap(zs);
    resetFlow();
  };

  const startRandom = () => {
    const r = randomQuestion();
    const label = `随机样品 ${new Date().toLocaleTimeString()}`;
    const zs = applyZero(r.micId, r.zr, '随机题设定');
    setQid('random');
    setSample({ label, trueH: r.trueH });
    setMicId(r.micId);
    setSnap(zs);
    resetFlow();
  };

  // 首次进入加载第一题
  useEffect(() => {
    startQuestion(QUESTIONS[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchMic = (id: string) => {
    setMicId(id);
    setSnap(zeros[id]); // 同一件样品，换尺不换样；零点用该尺当前校零
    resetFlow();
  };

  const reclamp = () => {
    setSnap(zeros[micId]); // 用最新校零重新夹紧
    resetFlow();
  };

  const recalibrateHere = () => {
    const zs = applyZero(micId, randomZeroDiv(spec), '测量页重新校零');
    setSnap(zs);
    resetFlow();
  };

  const submitRaw = () => {
    const t = parseInt(thimbleIn, 10);
    if (isNaN(t) || t < 0 || t >= spec.divisions) {
      setRawFb([{ part: '转筒', ok: false, text: `转筒格数请填 0～${spec.divisions - 1} 的整数。` }]);
      return;
    }
    const mmH = Math.floor(cSleeve / 100) * 100;
    const half = cSleeve % 100 === 50;
    let sleeveText = `固定尺应读 ${fmtH(cSleeve)} mm：转筒边缘已越过整毫米刻线 ${fmtH(mmH)} mm，其后的半毫米刻线${half ? '已经露出，要算 0.5 mm' : '尚未露出，不能算 0.5 mm'}。`;
    if (sleeveSel === cSleeve + 50) sleeveText += ' 你多算了一条还没露出的半毫米刻线。';
    else if (sleeveSel === cSleeve - 50) sleeveText += ' 你漏算了已经露出的半毫米刻线。';
    let thimbleText = `与读数基线对齐的是第 ${cThimble} 条刻线，每格 ${fmtH(dH)} mm → ${cThimble} × ${fmtH(dH)} = ${fmtH(cThimble * dH)} mm。`;
    if (t === (cThimble + spec.divisions / 2) % spec.divisions) thimbleText += ' 你读到了对侧的刻线。';
    const fb: PartFb[] = [
      { part: '固定尺', ok: sleeveSel === cSleeve, text: sleeveText },
      { part: '转筒', ok: t === cThimble, text: thimbleText },
    ];
    setRawFb(fb);
    if (fb.every((f) => f.ok)) setStep('correct');
  };

  const submitFinal = () => {
    const v = parseFloat(finalIn);
    if (isNaN(v)) {
      setFinalFb({ ok: false, text: '请填入数字，单位 mm。' });
      return;
    }
    const sH = Math.round(v * 100);
    const ok = sH === cFinal;
    let text = `零点读数 ${zr} 格，即${e === 0 ? '无零偏' : e > 0 ? `正偏 ${fmtH(e)} mm` : `负偏 ${fmtH(-e)} mm`}；最终读数 = 原始读数 ${fmtH(raw)} − (${fmtSignedH(e)}) = ${fmtH(cFinal)} mm。`;
    if (!ok && sH === raw + e) text += ' 你的修正方向反了：正偏要减去，负偏要加回。';
    else if (!ok && sH === raw) text += ' 你还没有做零点修正。';
    setFinalFb({ ok, text });
    if (!saved && snap) {
      addAttempt({
        id: uid(),
        ts: Date.now(),
        micId,
        zeroSessionId: snap.id,
        zr,
        sampleLabel: sample.label,
        trueH: sample.trueH,
        posH,
        sSleeveH: sleeveSel,
        sThimble: parseInt(thimbleIn, 10),
        sFinalH: sH,
        cSleeveH: cSleeve,
        cThimble,
        cFinalH: cFinal,
        included: true,
      });
      setSaved(true);
    }
    if (ok) setStep('done');
  };

  const nextQuestion = () => {
    const idx = QUESTIONS.findIndex((q) => q.id === qid);
    if (idx >= 0 && idx < QUESTIONS.length - 1) startQuestion(QUESTIONS[idx + 1]);
    else startRandom();
  };

  return (
    <section>
      <div className="row">
        <label>
          题目{' '}
          <select
            value={qid}
            onChange={(ev) => {
              const q = QUESTIONS.find((x) => x.id === ev.target.value);
              if (q) startQuestion(q);
              else startRandom();
            }}
          >
            {QUESTIONS.map((q) => <option key={q.id} value={q.id}>{q.label}</option>)}
            <option value="random">随机一题</option>
          </select>
        </label>
        <button onClick={startRandom}>换一道随机题</button>
        <label>
          用尺{' '}
          <select value={micId} onChange={(e) => switchMic(e.target.value)}>
            {MICS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <span className="spec">{specLine(spec)}</span>
      </div>

      <p>样品「{sample.label}」已夹紧。先按图读出<b>原始读数</b>（此时不告诉你零点），读对后才能看零点修正。</p>
      <MicrometerView spec={spec} posH={posH} rotation={rotation} showSample />

      {step === 'read' && (
        <div className="panel">
          <div className="row">
            <label>
              固定尺读数{' '}
              <select value={sleeveSel} onChange={(e) => setSleeveSel(Number(e.target.value))}>
                {Array.from({ length: 21 }, (_, i) => i * 50).map((h) => (
                  <option key={h} value={h}>{fmtH(h)} mm</option>
                ))}
              </select>
            </label>
            <label>
              转筒读数（格）{' '}
              <input
                type="number" min={0} max={spec.divisions - 1} value={thimbleIn}
                onChange={(e) => setThimbleIn(e.target.value)} style={{ width: 90 }}
              />
            </label>
            <button onClick={submitRaw}>提交原始读数</button>
          </div>
        </div>
      )}

      {rawFb && (
        <ul className="feedback">
          {rawFb.map((f) => (
            <li key={f.part} className={f.ok ? 'ok' : 'bad'}>
              {f.ok ? '✓' : '✗'} <b>{f.part}</b>：{f.text}
            </li>
          ))}
        </ul>
      )}

      {step !== 'read' && snap && (
        <div className="panel">
          <p>
            原始读数对了。本次校零（#{snap.id}，{snap.source}）：零点读数 <b>{zr}</b> 格，
            即{e === 0 ? '无零偏' : e > 0 ? `正偏 ${fmtH(e)} mm` : `负偏 ${fmtH(-e)} mm`}，
            修正值 = {fmtSignedH(-e)} mm。请算出最终读数。
          </p>
          {step === 'correct' && (
            <div className="row">
              <label>
                最终读数（mm）{' '}
                <input
                  type="text" value={finalIn} placeholder="例如 7.32"
                  onChange={(e) => setFinalIn(e.target.value)} style={{ width: 110 }}
                />
              </label>
              <button onClick={submitFinal}>提交最终读数</button>
            </div>
          )}
          {finalFb && (
            <p className={finalFb.ok ? 'ok' : 'bad'}>{finalFb.ok ? '✓' : '✗'} {finalFb.text}</p>
          )}
        </div>
      )}

      {step === 'done' && (
        <div className="panel done">
          <p className="big">
            完成！最终读数 <b>{fmtH(cFinal)} mm</b>，样品真实尺寸 {fmtH(sample.trueH)} mm。
            {posH !== sample.trueH &&
              `（该尺分度值 ${fmtH(dH)} mm，${fmtH(sample.trueH)} mm 不在刻格上，主轴按读数精度停在最近一格 ${fmtH(posH)} mm）`}
          </p>
          <Breakdown spec={spec} posH={posH} zr={zr} trueH={sample.trueH} />
          <div className="row">
            <button onClick={nextQuestion}>下一题</button>
            <button onClick={reclamp}>用当前零点重新夹紧再测</button>
            <button onClick={() => goto('compare')}>去双尺对照看这件样品</button>
          </div>
        </div>
      )}

      <div className="row subtle">
        <button onClick={recalibrateHere}>重新校零</button>
        <button onClick={reclamp}>重新夹紧</button>
        <span className="hint">
          重新校零会产生新的零点记录；已提交的测量仍按当时的尺和零点判断，不会跟着新零偏改。
        </span>
      </div>
    </section>
  );
}
