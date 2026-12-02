import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Base,
  BASES,
  BASE_NAMES,
  baseDigitsHint,
  digitValue,
  parseOperand,
  toDigitChar,
} from './lib/base';
import { Step, applySteps, colLabel, narrate } from './lib/steps';
import { Worksheet, buildWorksheet } from './lib/worksheet';
import { Mode, VerticalForm } from './components/VerticalForm';
import './styles.css';

interface Msg {
  type: 'info' | 'error' | 'success';
  text: string;
}

const PRESETS: { label: string; base: Base; a: string; b: string }[] = [
  { label: '十进制 · 连续跨零 1000 − 1', base: 10, a: '1000', b: '1' },
  { label: '二进制 · 连续跨零 10000 − 1', base: 2, a: '10000', b: '1' },
  { label: '八进制 · 跨零 406 − 157', base: 8, a: '406', b: '157' },
  { label: '十六进制 · 字母混排 F0A − B9', base: 16, a: 'F0A', b: 'B9' },
  { label: '十六进制 · 跨两列零 A000 − F', base: 16, a: 'A000', b: 'F' },
  { label: '十进制 · 结果为负 52 − 78', base: 10, a: '52', b: '78' },
];

export default function App() {
  const [base, setBase] = useState<Base>(10);
  const [aRaw, setARaw] = useState('1000');
  const [bRaw, setBRaw] = useState('1');
  const [mode, setMode] = useState<Mode>('demo');
  const [showZeros, setShowZeros] = useState(true);
  const [pauseQuiz, setPauseQuiz] = useState(true);

  const [cursor, setCursor] = useState(0); // 已应用的步数
  const [maxCursor, setMaxCursor] = useState(0); // 历史上走到过的最远步数（回退后重走不再设卡）
  const [selTarget, setSelTarget] = useState<number | null>(null); // 练习：已选中的要借位列
  const [quiz, setQuiz] = useState<{ col: number } | null>(null); // 演示：跨零提问
  const [playing, setPlaying] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [answerInput, setAnswerInput] = useState('');

  // ---- 输入校验 ----
  const parsedA = useMemo(() => parseOperand(aRaw, base), [aRaw, base]);
  const parsedB = useMemo(() => parseOperand(bRaw, base), [bRaw, base]);
  const inputError = useMemo(() => {
    const parts: string[] = [];
    if (!aRaw.trim() || !bRaw.trim()) parts.push('请输入两个操作数。');
    const fmtBad = (raw: string, invalid: number[]) =>
      invalid.map((i) => `“${raw[i]}”（从左数第 ${i + 1} 位）`).join('、');
    if (parsedA.invalid.length)
      parts.push(`被减数里 ${fmtBad(aRaw, parsedA.invalid)} 不是${BASE_NAMES[base]}数字。`);
    if (parsedB.invalid.length)
      parts.push(`减数里 ${fmtBad(bRaw, parsedB.invalid)} 不是${BASE_NAMES[base]}数字。`);
    if (parts.length) parts.push(`${BASE_NAMES[base]}只能用这些数字：${baseDigitsHint(base)}。`);
    return parts.join(' ');
  }, [aRaw, bRaw, parsedA, parsedB, base]);

  const ws: Worksheet | null = useMemo(
    () => (inputError ? null : buildWorksheet(base, aRaw, bRaw)),
    [inputError, base, aRaw, bRaw],
  );
  const steps = useMemo(() => ws?.steps ?? [], [ws]);

  // ---- 换题即重置进度 ----
  const wsKey = ws?.key ?? '';
  useEffect(() => {
    setCursor(0);
    setMaxCursor(0);
    setSelTarget(null);
    setQuiz(null);
    setPlaying(false);
    setAnswerInput('');
    setMsg(null);
  }, [wsKey]);

  // ---- 当前竖式状态（由前 cursor 步唯一决定） ----
  const view = useMemo(() => {
    if (!ws) return null;
    if (ws.equal)
      return {
        topNow: [...ws.top],
        changed: Array<boolean>(ws.len).fill(false),
        answer: ws.top.map(() => 0 as number | null),
      };
    return applySteps(ws.len, ws.top, steps, cursor);
  }, [ws, steps, cursor]);

  // 当前正在算的列 = 下一个 compute 步所在的列
  const workCol = useMemo(() => {
    for (let i = cursor; i < steps.length; i++)
      if (steps[i].kind === 'compute') return steps[i].col;
    return null;
  }, [steps, cursor]);

  // ---- 练习模式：说明性步骤（看列 / 不用借位）自动跳过 ----
  useEffect(() => {
    if (mode !== 'practice' || !ws || ws.equal) return;
    const s = steps[cursor];
    if (s && (s.kind === 'check' || s.kind === 'no-borrow')) {
      const nc = cursor + 1;
      setCursor(nc);
      setMaxCursor((m) => Math.max(m, nc));
    }
  }, [mode, cursor, ws, steps]);

  // ---- 步进控制 ----
  function gateMessageAt(step: Step, at: number): string | null {
    if (step.kind === 'borrow-source')
      return '这一列不够减：先点需要借位的那一列，再点它左边能借出 1 的列。';
    if (step.kind === 'borrow-pass' || step.kind === 'borrow-receive') {
      const prev = steps[at - 1];
      const cont =
        prev &&
        (prev.kind === 'borrow-source' || prev.kind === 'borrow-pass') &&
        prev.forCol === step.forCol;
      return cont ? null : '先完成借位选择。';
    }
    if (step.kind === 'compute') return '在答案格里填出这一列的结果，再按确认。';
    return null;
  }

  /** 演示模式：遇到连续跨两列及以上零的转借时，停下来提问。返回 true 表示已暂停 */
  function maybeQuiz(step: Step, at: number): boolean {
    if (mode !== 'demo' || !pauseQuiz || !ws) return false;
    if (step.kind !== 'borrow-pass') return false;
    if (at > 0 && steps[at - 1].kind === 'borrow-pass') return false; // 只在链首停一次
    let n = 0;
    while (steps[at + n]?.kind === 'borrow-pass') n++;
    if (n < 2) return false;
    setQuiz({ col: step.col });
    setMsg({ type: 'info', text: '先别急着看答案——猜猜这列会变成几？' });
    return true;
  }

  function applyOne(at: number) {
    const nc = at + 1;
    setCursor(nc);
    setMaxCursor((m) => Math.max(m, nc));
    setMsg({ type: 'info', text: narrate(steps[at], ws!.base, ws!.len) });
  }

  function tryAdvance(): boolean {
    if (!ws || ws.equal || cursor >= steps.length || quiz) return false;
    const step = steps[cursor];
    if (mode === 'practice' && cursor >= maxCursor) {
      const g = gateMessageAt(step, cursor);
      if (g) {
        setMsg({ type: 'info', text: g });
        return false;
      }
    }
    if (maybeQuiz(step, cursor)) return false;
    applyOne(cursor);
    return true;
  }

  /** 一次走完当前列（到本列答案写出为止），演示提问和练习设卡依然生效 */
  function completeColumn() {
    if (!ws || ws.equal || quiz) return;
    let c = cursor;
    while (c < steps.length) {
      const s = steps[c];
      if (mode === 'practice' && c >= maxCursor) {
        const g = gateMessageAt(s, c);
        if (g) {
          setMsg({ type: 'info', text: g });
          break;
        }
      }
      if (maybeQuiz(s, c)) break;
      c++;
      if (s.kind === 'compute') break;
    }
    if (c > cursor) {
      setCursor(c);
      setMaxCursor((m) => Math.max(m, c));
      setMsg({ type: 'info', text: narrate(steps[c - 1], ws.base, ws.len) });
    }
  }

  function stepBack() {
    if (!ws || cursor === 0) return;
    setQuiz(null);
    setSelTarget(null);
    const nc = cursor - 1;
    setCursor(nc);
    setMsg({
      type: 'info',
      text: nc === 0 ? '回到了开头。' : `退后一步。上一步是：${narrate(steps[nc - 1], ws.base, ws.len)}`,
    });
  }

  // ---- 练习模式：点列借位 ----
  function onCellClick(col: number) {
    if (!ws || !view || mode !== 'practice' || ws.equal) return;
    if (workCol === null) {
      setMsg({ type: 'info', text: '已经全部算完啦。' });
      return;
    }
    // 第二阶段：已选中要借位的列，现在选“从哪列借”
    if (selTarget !== null) {
      if (col === selTarget) {
        setSelTarget(null);
        setMsg({ type: 'info', text: '已取消选择。' });
        return;
      }
      if (col > selTarget) {
        setMsg({ type: 'error', text: '借位只能往左找：右边是更小的位，借不出。' });
        return;
      }
      if (view.topNow[col] === 0) {
        setMsg({ type: 'error', text: `${colLabel(col, ws.len)}是 0，借不出来，再往左找。` });
        return;
      }
      const step = steps[cursor];
      if (step?.kind === 'borrow-source' && col === step.col) {
        setSelTarget(null);
        applyOne(cursor); // 借出成功，之后可以一小步一小步看 0 怎么转借
        setMsg({
          type: 'success',
          text: `选对了！${narrate(step, ws.base, ws.len)} 按「下一小步」看借位怎么逐列往右传。`,
        });
      } else {
        setMsg({
          type: 'error',
          text: '这列能借，但它和要借的列之间还隔着更近的非零列——先从最近的那一列借。',
        });
      }
      return;
    }
    // 第一阶段：点“要借位的列”
    if (col > workCol) {
      setMsg({ type: 'error', text: '这一列已经算完了，看左边还没算的列。' });
      return;
    }
    if (col < workCol) {
      setMsg({ type: 'error', text: `还没轮到这一列，先算${colLabel(workCol, ws.len)}。` });
      return;
    }
    const step = steps[cursor];
    if (!step) return;
    if (step.kind === 'compute') {
      setMsg({ type: 'info', text: '这一列上面够减，不用借位，直接在答案格填结果。' });
    } else if (step.kind === 'borrow-source') {
      setSelTarget(col);
      setMsg({ type: 'info', text: `对，${colLabel(col, ws.len)}不够减。再点它左边能借出 1 的列。` });
    } else if (step.kind === 'borrow-pass' || step.kind === 'borrow-receive') {
      setMsg({ type: 'info', text: '借位正在进行，按「下一小步」看它逐列往右传。' });
    }
  }

  // ---- 练习模式：提交答案 ----
  function submitAnswer() {
    if (!ws || mode !== 'practice') return;
    const step = steps[cursor];
    if (!step) return;
    if (step.kind !== 'compute') {
      setMsg({
        type: 'error',
        text: '这一列还不够减，要先借位：先点这一列，再点左边能借出 1 的列。',
      });
      return;
    }
    const v = digitValue(answerInput.trim());
    if (!answerInput.trim() || v < 0 || v >= ws.base) {
      setMsg({
        type: 'error',
        text: `请填一个${BASE_NAMES[ws.base]}数字（${baseDigitsHint(ws.base)}）。`,
      });
      return;
    }
    if (v === step.value) {
      applyOne(cursor);
      setAnswerInput('');
      setMsg({ type: 'success', text: `对了！${narrate(step, ws.base, ws.len)}` });
    } else {
      setMsg({
        type: 'error',
        text: `不对，再算算：${step.topVal} − ${toDigitChar(step.botVal!)} = ?`,
      });
    }
  }

  // ---- 演示模式：跨零提问 ----
  function quizPick(v: number) {
    if (!ws || !quiz) return;
    if (v === ws.base - 1) {
      setQuiz(null);
      applyOne(cursor);
      setMsg({
        type: 'success',
        text: `猜对了！0 自己借不出，它把左边借来的 1 当 ${ws.base}，再传 1 给右边，自己留下 ${ws.base - 1}。`,
      });
    } else {
      setMsg({
        type: 'error',
        text: `不对。想想：0 借不出去，它先从左边接 1 当 ${ws.base}，再借 1 给右边，自己还剩几？再选一次。`,
      });
    }
  }

  // ---- 自动播放（演示模式） ----
  const advanceRef = useRef(tryAdvance);
  advanceRef.current = tryAdvance;
  useEffect(() => {
    if (!playing) return;
    const t = window.setInterval(() => {
      if (!advanceRef.current()) setPlaying(false);
    }, 1200);
    return () => window.clearInterval(t);
  }, [playing]);

  // ---- 例题与重做 ----
  function redo(text = '已重置，从头再来一遍。') {
    setCursor(0);
    setMaxCursor(0);
    setSelTarget(null);
    setQuiz(null);
    setPlaying(false);
    setAnswerInput('');
    setMsg({ type: 'info', text });
  }

  function loadPreset(p: (typeof PRESETS)[number]) {
    setBase(p.base);
    setARaw(p.a);
    setBRaw(p.b);
    redo(`已载入例题：${p.label}`);
  }

  const done = !!ws && !ws.equal && steps.length > 0 && cursor >= steps.length;
  const answerStr = view
    ? view.answer.map((v) => (v === null ? '' : toDigitChar(v))).join('').replace(/^0+(?=.)/, '')
    : '';
  const quizOptions = ws ? Array.from(new Set([0, 1, ws.base - 1, ws.base])) : [];

  return (
    <div className="app">
      <h1>进位制竖式减法 · 借位一步一步看</h1>

      <section className="panel bar">
        <span className="grp">
          进位制：
          {BASES.map((b) => (
            <button
              key={b}
              className={b === base ? 'on' : ''}
              onClick={() => setBase(b)}
            >
              {BASE_NAMES[b]}
            </button>
          ))}
        </span>
        <span className="grp">
          模式：
          <button className={mode === 'demo' ? 'on' : ''} onClick={() => setMode('demo')}>
            课堂演示
          </button>
          <button
            className={mode === 'practice' ? 'on' : ''}
            onClick={() => setMode('practice')}
          >
            自己练习
          </button>
        </span>
        <label className="chk">
          <input
            type="checkbox"
            checked={showZeros}
            onChange={(e) => setShowZeros(e.target.checked)}
          />
          显示前导零
        </label>
        <label className="chk" title="演示模式下，借位连续跨过两列及以上零时先提问">
          <input
            type="checkbox"
            checked={pauseQuiz}
            onChange={(e) => setPauseQuiz(e.target.checked)}
          />
          跨两列零时暂停提问（演示）
        </label>
      </section>

      <section className="panel operands">
        <label>
          被减数
          <input
            className="opinput"
            value={aRaw}
            onChange={(e) => setARaw(e.target.value)}
            placeholder="如 1000"
            spellCheck={false}
          />
        </label>
        <span className="minus">−</span>
        <label>
          减数
          <input
            className="opinput"
            value={bRaw}
            onChange={(e) => setBRaw(e.target.value)}
            placeholder="如 1"
            spellCheck={false}
          />
        </label>
        {(parsedA.invalid.length > 0 || parsedB.invalid.length > 0) && (
          <div className="strips">
            {[['被减数', aRaw, parsedA.invalid], ['减数', bRaw, parsedB.invalid]].map(
              ([name, raw, invalid]) =>
                (invalid as number[]).length > 0 && (
                  <div key={name as string} className="strip-row">
                    {name as string}：
                    {(raw as string).split('').map((ch, i) => (
                      <span
                        key={i}
                        className={(invalid as number[]).includes(i) ? 'bad' : ''}
                      >
                        {ch}
                      </span>
                    ))}
                  </div>
                ),
            )}
          </div>
        )}
      </section>

      <section className="panel presets">
        课堂例题：
        {PRESETS.map((p) => (
          <button key={p.label} onClick={() => loadPreset(p)}>
            {p.label}
          </button>
        ))}
      </section>

      {inputError && <div className="banner error">{inputError}</div>}

      {ws?.negative && (
        <div className="banner warn">
          <strong>被减数比减数小，结果是负数。</strong> 下面已交换成「大 − 小」来演算，最后别忘了负号。
          <details>
            <summary>为什么结果是负的？</summary>
            减法就是“从被减数里拿走减数”。被减数比减数小，拿不够，差的那部分就是负的。
            所以先算 大 − 小 得到差，再添上负号，就是原题的答案。
          </details>
        </div>
      )}

      {ws?.equal && (
        <div className="banner info">
          两个数相等，差就是 0（全零也一样），不需要借位。换一组数试试借位吧。
        </div>
      )}

      {ws && view && (
        <VerticalForm
          ws={ws}
          view={view}
          mode={mode}
          workCol={workCol}
          selTarget={selTarget}
          showZeros={showZeros}
          answerInput={answerInput}
          onAnswerInput={setAnswerInput}
          onAnswerSubmit={submitAnswer}
          onCellClick={onCellClick}
        />
      )}

      {ws && !ws.equal && (
        <section className="panel stepctrl">
          <button onClick={stepBack} disabled={cursor === 0}>
            ◀ 上一小步
          </button>
          <button onClick={() => tryAdvance()} disabled={cursor >= steps.length}>
            下一小步 ▶
          </button>
          <button onClick={completeColumn} disabled={cursor >= steps.length}>
            完成本列 ⏭
          </button>
          {mode === 'demo' && (
            <button onClick={() => setPlaying((p) => !p)}>
              {playing ? '⏸ 暂停播放' : '▶ 自动播放'}
            </button>
          )}
          {mode === 'practice' && <button onClick={submitAnswer}>确认答案</button>}
          <button onClick={() => redo()}>↺ 重做本题</button>
          <span className="progress">
            第 {cursor} / {steps.length} 小步
          </span>
        </section>
      )}

      {quiz && ws && (
        <div className="quiz">
          <p>
            ✋ 停一下：{colLabel(quiz.col, ws.len)}是 0，借位从它身上经过之后，它会变成几？
          </p>
          <div className="quiz-opts">
            {quizOptions.map((v) => (
              <button key={v} onClick={() => quizPick(v)}>
                {v < ws.base
                  ? toDigitChar(v) + (v >= 10 ? `（十进制 ${v}）` : '')
                  : String(v)}
              </button>
            ))}
          </div>
        </div>
      )}

      {msg && <div className={`msg ${msg.type}`}>{msg.text}</div>}

      {done && (
        <div className="banner success">
          🎉 演算完成！
          {ws.negative
            ? ` 原题是小的减大的，所以结果带负号：−${answerStr}`
            : ` 结果：${answerStr}`}
        </div>
      )}
    </div>
  );
}
