import { useMemo, useState } from 'react';
import {
  CAL_A,
  CAL_B,
  DEFAULT_RULE,
  LeapRule,
  affectedMonths,
  dateToAbs,
  monthsOfYear,
  sameRule,
  totalDays,
  yearStartAbs,
} from './calendar';
import { CalendarColumn } from './components/CalendarColumn';
import './styles.css';

interface Bookmark {
  year: number;
  monthName: string;
  day: number;
}

const EXERCISE_TEXT: Record<number, string> = {
  1: '练习一 · 闰月的头与尾：已选中潮历第一个闰月的第 1 天，并把整个闰月画成活动时间段。看看这 9 天在山历上落在哪个月、第几天。',
  2: '练习二 · 谁先换年：潮历已经翻到第 2 年，山历还停在第 1 年。看看被选中的这一天在两本历上分别怎么写，想一想哪本历先"换年"、为什么。',
  3: '练习三 · 规则一改，日期没了：书签记住了「闰潮六月 5日」。现在请老师在上方把闰月规则改掉（比如改成每隔 4 年），再看看书签日期还在不在、选中的这一天变成了什么。',
};

export default function App() {
  const [rule, setRule] = useState<LeapRule>({ ...DEFAULT_RULE });
  const [draft, setDraft] = useState<LeapRule>({ ...DEFAULT_RULE });
  const [ruleLocked, setRuleLocked] = useState(false);
  const [abs, setAbs] = useState(0);
  const [range, setRange] = useState<{ a: number; b: number } | null>(null);
  const [bookmark, setBookmark] = useState<Bookmark | null>(null);
  const [exercise, setExercise] = useState<number | null>(null);

  const absMax = useMemo(
    () => Math.max(totalDays(CAL_A, null), totalDays(CAL_B, rule)) - 1,
    [rule],
  );
  const select = (n: number) => setAbs(Math.max(0, Math.min(absMax, Math.round(n))));

  const ruleChanged = !sameRule(rule, DEFAULT_RULE);
  const affected = useMemo(
    () => (ruleChanged ? affectedMonths(CAL_B, DEFAULT_RULE, rule) : new Set<string>()),
    [rule, ruleChanged],
  );

  const setEdge = (edge: 'a' | 'b') => {
    setRange((r) => {
      const next = r ? { ...r } : { a: abs, b: abs };
      next[edge] = abs;
      return next.a <= next.b ? next : { a: next.b, b: next.a };
    });
  };

  const applyRule = () => {
    setRule({ ...draft });
    setRuleLocked(true);
  };
  const resetRule = () => {
    setRule({ ...DEFAULT_RULE });
    setDraft({ ...DEFAULT_RULE });
    setRuleLocked(false);
  };

  const runExercise = (id: number) => {
    setExercise(id);
    if (id === 1) {
      // 第一个闰年（年份 = 规则里的"每隔几年"），选中闰月第 1 天，时间段覆盖整个闰月
      const y = rule.every;
      const leap = monthsOfYear(CAL_B, rule, y).find((mo) => mo.leap)!;
      const start = dateToAbs(CAL_B, rule, y, leap.index, 1)!;
      setAbs(start);
      setRange({ a: start, b: start + leap.days - 1 });
      setBookmark(null);
    } else if (id === 2) {
      // 潮历第 2 年的第 1 天：此时山历还在第 1 年
      const start = yearStartAbs(CAL_B, rule, 2);
      setAbs(start);
      setRange({ a: start - 8, b: start + 8 });
      setBookmark(null);
    } else {
      // 先把规则恢复默认，选中闰月里的某一天并记下书签，再请老师改规则
      const r = { ...DEFAULT_RULE };
      setRule(r);
      setDraft(r);
      setRuleLocked(false);
      const y = DEFAULT_RULE.every;
      const leap = monthsOfYear(CAL_B, r, y).find((mo) => mo.leap)!;
      const day = Math.min(5, leap.days);
      const start = dateToAbs(CAL_B, r, y, leap.index, day)!;
      setAbs(start);
      setRange(null);
      setBookmark({ year: y, monthName: leap.name, day });
    }
  };

  const bookmarkExists =
    bookmark != null &&
    monthsOfYear(CAL_B, rule, bookmark.year).some(
      (mo) => mo.name === bookmark.monthName && bookmark.day <= mo.days,
    );

  return (
    <div className="app">
      <header>
        <h1>双历法日期转换 · 为什么加一个闰月，后面的日期都会被推开？</h1>
        <p className="epoch">
          两套历法从同一天出发：<b>第 1 天 = 山历 第1年 山一月 1日 = 潮历 第1年 潮一月 1日</b>
          。当前选中的是从起点数的第 <b>{abs + 1}</b> 天（年份范围：第 1 ~ 40 年）。
        </p>
      </header>

      <section className="panel">
        <h2>闰月规则（老师可以改一次，看看差异）</h2>
        <div className="rule-line">
          <span>山历：12 个月，单数月 31 天、双数月 30 天，每年 366 天，没有闰月。</span>
        </div>
        <div className="rule-line">
          <span>潮历：12 个月，每月 29 天；每隔</span>
          <input
            type="number"
            min={2}
            max={6}
            value={draft.every}
            disabled={ruleLocked}
            onChange={(e) => setDraft({ ...draft, every: Number(e.target.value) })}
          />
          <span>年，在</span>
          <select
            value={draft.afterMonth}
            disabled={ruleLocked}
            onChange={(e) => setDraft({ ...draft, afterMonth: Number(e.target.value) })}
          >
            {CAL_B.monthNames.map((n, i) => (
              <option key={i} value={i + 1}>
                {n}
              </option>
            ))}
          </select>
          <span>之后，多加一个</span>
          <input
            type="number"
            min={1}
            max={15}
            value={draft.days}
            disabled={ruleLocked}
            onChange={(e) => setDraft({ ...draft, days: Number(e.target.value) })}
          />
          <span>天的短月（闰月）。</span>
          {!ruleLocked ? (
            <button className="primary" onClick={applyRule}>
              应用这条规则
            </button>
          ) : (
            <button onClick={resetRule}>恢复默认规则（可再改一次）</button>
          )}
        </div>
        {ruleChanged && (
          <div className="banner">
            规则已修改：现在每 {rule.every} 年在{CAL_B.monthNames[rule.afterMonth - 1]}后加 {rule.days} 天闰月。
            潮历共有 <b>{affected.size}</b> 个月份受到影响（月份小格上的 ⚠ 红框）。
            选中的那一天没有动，但它在潮历上的名字可能变了。
          </div>
        )}
      </section>

      <section className="panel">
        <h2>课堂练习</h2>
        <div className="ex-btns">
          <button onClick={() => runExercise(1)}>练习一 · 闰月的头与尾</button>
          <button onClick={() => runExercise(2)}>练习二 · 谁先换年</button>
          <button onClick={() => runExercise(3)}>练习三 · 规则改了，日期没了</button>
        </div>
        {exercise != null && <p className="ex-text">{EXERCISE_TEXT[exercise]}</p>}
        {bookmark && (
          <div className={`bookmark${bookmarkExists ? '' : ' gone'}`}>
            🔖 书签：潮历 第{bookmark.year}年 {bookmark.monthName} {bookmark.day}日 ——{' '}
            {bookmarkExists
              ? '在当前规则下仍然存在。'
              : '⚠ 在当前规则下已经不存在了！看看选中的这一天现在叫什么名字。'}
          </div>
        )}
      </section>

      {range && (
        <section className="panel range-bar">
          <span>
            活动时间段：从起点后第 {range.a + 1} 天到第 {range.b + 1} 天，共{' '}
            <b>{range.b - range.a + 1}</b> 天。两栏中紫色高亮的就是整段时间。
          </span>
          <button onClick={() => setRange(null)}>清除时间段</button>
        </section>
      )}

      <main className="columns">
        <CalendarColumn
          cal={CAL_A}
          rule={null}
          abs={abs}
          absMax={absMax}
          range={range}
          onSelect={select}
          onSetEdge={setEdge}
        />
        <CalendarColumn
          cal={CAL_B}
          rule={rule}
          compareRule={ruleChanged ? DEFAULT_RULE : null}
          affected={affected}
          abs={abs}
          absMax={absMax}
          range={range}
          onSelect={select}
          onSetEdge={setEdge}
        />
      </main>
    </div>
  );
}
