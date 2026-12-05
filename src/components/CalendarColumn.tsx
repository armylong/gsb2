import { useEffect, useMemo, useState } from 'react';
import {
  CalendarDef,
  LeapRule,
  MAX_YEAR,
  absToDate,
  dateToAbs,
  formatDate,
  monthsOfYear,
  totalDays,
  yearStartAbs,
} from '../calendar';

interface ColProps {
  cal: CalendarDef;
  rule: LeapRule | null;
  /** 用于对比的旧规则（仅潮历在老师改过规则后传入） */
  compareRule?: LeapRule | null;
  /** 受规则修改影响的月份键集合 `${year}:${monthIndex}` */
  affected?: Set<string>;
  abs: number;
  absMax: number;
  range: { a: number; b: number } | null;
  onSelect(abs: number): void;
  onSetEdge(edge: 'a' | 'b'): void;
}

export function CalendarColumn(props: ColProps) {
  const { cal, rule, abs, range } = props;
  const date = absToDate(cal, rule, abs);
  const [year, setYear] = useState(date?.year ?? 1);

  // 选中日期变化时，把视图翻到它所在的年份
  useEffect(() => {
    if (date) setYear(date.year);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abs, rule]);

  const months = useMemo(() => monthsOfYear(cal, rule, year), [cal, rule, year]);
  const yearStart = yearStartAbs(cal, rule, year);

  // 时间段的边界提示：跨闰月 / 跨年末 / 超出范围
  const chips = useMemo(() => {
    if (!range) return [];
    const out: string[] = [];
    const da = absToDate(cal, rule, range.a);
    const db = absToDate(cal, rule, range.b);
    const total = totalDays(cal, rule);
    if (!da) out.push(`⚠ 起点超出${cal.name}范围（本历法一共只有 ${total} 天）`);
    if (!db) {
      const last = absToDate(cal, rule, total - 1)!;
      out.push(`⚠ 终点超出${cal.name}范围，本历法最后一天是 ${formatDate(last)}`);
    }
    if (da && db && da.year !== db.year) {
      out.push(`跨年末：从第 ${da.year} 年一直走到第 ${db.year} 年`);
    }
    if (cal.hasLeap && rule) {
      const y0 = da?.year ?? 1;
      const y1 = db?.year ?? MAX_YEAR;
      const hit: string[] = [];
      for (let y = Math.max(1, y0); y <= Math.min(MAX_YEAR, y1); y++) {
        const ys = yearStartAbs(cal, rule, y);
        for (const mo of monthsOfYear(cal, rule, y)) {
          if (!mo.leap) continue;
          const s = ys + mo.start;
          const e = s + mo.days - 1;
          if (e >= range.a && s <= range.b) hit.push(`第${y}年${mo.name}`);
        }
      }
      if (hit.length) out.push(`跨过闰月：${hit.join('、')}`);
    }
    return out;
  }, [cal, rule, range]);

  // 规则修改后，同一个 abs 在新旧规则下的日期对照
  const shiftNote = useMemo(() => {
    if (!props.compareRule) return null;
    const oldD = absToDate(cal, props.compareRule, abs);
    if (!oldD || !date) return null;
    if (oldD.year === date.year && oldD.month.name === date.month.name && oldD.day === date.day) return null;
    return `⚠ 这一天受规则修改影响：按原规则它本来是「${formatDate(oldD)}」`;
  }, [props.compareRule, cal, abs, date]);

  const ruleText = cal.hasLeap && rule
    ? `12 个月 × 29 天 · 每 ${rule.every} 年在${cal.monthNames[rule.afterMonth - 1]}后加 ${rule.days} 天闰月`
    : '12 个月 · 单数月 31 天 / 双数月 30 天 · 每年 366 天 · 无闰月';

  return (
    <section className={`column cal-${cal.id.toLowerCase()}`}>
      <h2>{cal.name}</h2>
      <p className="rule-text">规则：{ruleText}</p>

      <div className="sel-box">
        <button onClick={() => props.onSelect(abs - 1)} disabled={abs <= 0}>
          ◀ 前一天
        </button>
        <div className="sel-date">
          {date ? (
            <>
              <div className="big">{formatDate(date)}</div>
              <div className="doy">
                这一年走到了第 <b>{date.dayOfYear}</b> 天 / 全年共 {date.yearLen} 天
              </div>
            </>
          ) : (
            <div className="big warn">这一天不在{cal.name}范围内</div>
          )}
        </div>
        <button onClick={() => props.onSelect(abs + 1)} disabled={abs >= props.absMax}>
          后一天 ▶
        </button>
      </div>

      {shiftNote && <div className="note">{shiftNote}</div>}

      <DateInput cal={cal} rule={rule} abs={abs} onSelect={props.onSelect} />

      <div className="range-btns">
        <button onClick={() => props.onSetEdge('a')}>把选中日设为活动开始</button>
        <button onClick={() => props.onSetEdge('b')}>把选中日设为活动结束</button>
      </div>

      <div className="year-nav">
        <button disabled={year <= 1} onClick={() => setYear(year - 1)}>
          ◀
        </button>
        <span>
          第 {year} 年{months.some((m) => m.leap) ? '（闰年）' : ''}
        </span>
        <button disabled={year >= MAX_YEAR} onClick={() => setYear(year + 1)}>
          ▶
        </button>
      </div>

      <div className="month-grid">
        {months.map((mo) => {
          const mStart = yearStart + mo.start;
          const isAffected = props.affected?.has(`${year}:${mo.index}`) ?? false;
          return (
            <div
              key={mo.index}
              className={`month-cell${mo.leap ? ' leap' : ''}${isAffected ? ' affected' : ''}`}
            >
              <button
                className="month-head"
                title="点这里选中本月第 1 天"
                onClick={() => props.onSelect(mStart)}
              >
                {mo.leap && <span className="badge">闰</span>}
                {mo.name} · {mo.days}天{isAffected ? ' ⚠' : ''}
              </button>
              <div className="days">
                {Array.from({ length: mo.days }, (_, i) => {
                  const a = mStart + i;
                  const inRange = range != null && a >= range.a && a <= range.b;
                  const edge = range != null && (a === range.a || a === range.b);
                  return (
                    <button
                      key={i}
                      className={`day${a === abs ? ' sel' : ''}${inRange ? ' in-range' : ''}${edge ? ' edge' : ''}`}
                      onClick={() => props.onSelect(a)}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {chips.length > 0 && (
        <div className="chips">
          {chips.map((c, i) => (
            <div key={i} className="chip">
              {c}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** 文本方式输入日期：输错时就地修正，不动当前选中的日期 */
function DateInput({
  cal,
  rule,
  abs,
  onSelect,
}: {
  cal: CalendarDef;
  rule: LeapRule | null;
  abs: number;
  onSelect(abs: number): void;
}) {
  const [y, setY] = useState(1);
  const [m, setM] = useState(0);
  const [d, setD] = useState(1);
  const [hint, setHint] = useState('');

  // 外部选中变化时同步输入框
  useEffect(() => {
    const dt = absToDate(cal, rule, abs);
    if (dt) {
      setY(dt.year);
      setM(dt.month.index);
      setD(dt.day);
      setHint('');
    }
  }, [abs, cal, rule]);

  const months = monthsOfYear(cal, rule, y);

  const commit = () => {
    const target = dateToAbs(cal, rule, y, m, d);
    if (target == null) {
      // 就地修正：夹到最近的有效日期，但不去覆盖当前选中的那一天
      const cy = Math.max(1, Math.min(MAX_YEAR, Math.trunc(y) || 1));
      const ms = monthsOfYear(cal, rule, cy);
      const cm = Math.max(0, Math.min(ms.length - 1, m));
      const cd = Math.max(1, Math.min(ms[cm].days, Math.trunc(d) || 1));
      setY(cy);
      setM(cm);
      setD(cd);
      setHint(
        `你输入的日期不存在，已就地修正为「第${cy}年 ${ms[cm].name} ${cd}日」。` +
          `当前选中的日期没有被改动；再按一次「跳到该日」才会跳过去。`,
      );
      return;
    }
    setHint('');
    onSelect(target);
  };

  return (
    <div className="date-input">
      <label>
        第
        <input
          type="number"
          min={1}
          max={MAX_YEAR}
          value={y}
          onChange={(e) => setY(Number(e.target.value))}
        />
        年
      </label>
      <label>
        <select value={m} onChange={(e) => setM(Number(e.target.value))}>
          {months.map((mo) => (
            <option key={mo.index} value={mo.index}>
              {mo.name}（{mo.days}天）
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="number"
          min={1}
          max={months[m]?.days ?? 31}
          value={d}
          onChange={(e) => setD(Number(e.target.value))}
        />
        日
      </label>
      <button onClick={commit}>跳到该日</button>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}
