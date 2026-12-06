import { useEffect, useMemo, useRef, useState } from 'react';
import type { RawReading, Segment, WindowRange } from './types';
import { buildItems, buildRoomModel, windowStats, type RoomModel } from './lib/core';
import { exportWindowCsv } from './lib/exportCsv';
import { ROOM_LABEL, sampleReadings } from './sampleData';
import { Chart } from './components/Chart';
import { ReadingTable } from './components/ReadingTable';
import { SegmentList } from './components/SegmentList';
import { WindowPanel } from './components/WindowPanel';

const ROOMS = ['A', 'B'] as const;
type Room = (typeof ROOMS)[number];

const segSig = (s: Segment) => `${s.kind}:${s.usage}:${s.start.value}->${s.end.value}`;

function locate(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('flash');
  window.setTimeout(() => el.classList.remove('flash'), 1800);
}

export default function App() {
  const [readings, setReadings] = useState<RawReading[]>(sampleReadings);
  const [granularity, setGranularity] = useState<15 | 60>(60);
  const [splitMode, setSplitMode] = useState<'long' | 'split'>('long');
  const [hideEst, setHideEst] = useState(false);
  const [win, setWin] = useState<WindowRange | null>(null);
  const [activeRoom, setActiveRoom] = useState<Room>('A');
  const [changed, setChanged] = useState<Record<Room, string[]>>({ A: [], B: [] });

  const models: Record<Room, RoomModel> = useMemo(
    () => ({ A: buildRoomModel('A', readings), B: buildRoomModel('B', readings) }),
    [readings],
  );

  const items = useMemo(
    () => ({
      A: buildItems(models.A.segments, granularity, splitMode),
      B: buildItems(models.B.segments, granularity, splitMode),
    }),
    [models, granularity, splitMode],
  );

  // 修改读数后, 找出签名变化过的段, 便于直接定位
  const prevRef = useRef<Record<Room, Map<string, string>> | null>(null);
  useEffect(() => {
    const next = { A: [] as string[], B: [] as string[] };
    for (const room of ROOMS) {
      const prev = prevRef.current?.[room];
      if (prev) {
        next[room] = models[room].segments
          .filter((s) => prev.get(s.id) !== undefined && prev.get(s.id) !== segSig(s))
          .map((s) => s.id);
      }
    }
    prevRef.current = {
      A: new Map(models.A.segments.map((s) => [s.id, segSig(s)])),
      B: new Map(models.B.segments.map((s) => [s.id, segSig(s)])),
    };
    if (next.A.length || next.B.length) setChanged(next);
  }, [models]);

  // 两房共用同一时间轴, 便于对照
  const domain = useMemo<[number, number]>(() => {
    const all = readings.map((r) => new Date(r.time).getTime());
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const pad = (hi - lo) * 0.02;
    return [lo - pad, hi + pad];
  }, [readings]);

  const stats = useMemo(() => {
    if (!win) return null;
    const a = Math.min(win.a, win.b);
    const b = Math.max(win.a, win.b);
    return ROOMS.map((room) => ({
      label: ROOM_LABEL[room],
      stats: windowStats(models[room].segments, items[room], a, b, hideEst),
    }));
  }, [win, models, items, hideEst]);

  const updateReading = (id: string, patch: Partial<RawReading>) =>
    setReadings((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const deleteReading = (id: string) => setReadings((rs) => rs.filter((r) => r.id !== id));

  const addReading = (room: Room) =>
    setReadings((rs) => {
      const mine = rs.filter((r) => r.room === room);
      const last = mine[mine.length - 1];
      const t = last ? new Date(last.time).getTime() + 30 * 60_000 : Date.now();
      const d = new Date(t);
      const p2 = (x: number) => String(x).padStart(2, '0');
      const time = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
      const id = `r${Math.max(0, ...rs.map((r) => parseInt(r.id.slice(1), 10) || 0)) + 1}`;
      return [
        ...rs,
        { id, room, time, value: last ? last.value : 0, meterSwap: false, note: '新增' },
      ];
    });

  const locateRow = (rowId: string) => locate(`row-${rowId}`);

  return (
    <div className="app">
      <header>
        <h1>用电读数练习 · 教室电表(虚构数据)</h1>
        <p className="muted">
          读数按累计量填写。漏抄的空白区间不等于不用电: 长区间的总量是实测的, 只是分布未知。
        </p>
        <div className="toolbar">
          <label>
            时间粒度
            <select value={granularity} onChange={(e) => setGranularity(Number(e.target.value) as 15 | 60)}>
              <option value={15}>15 分钟</option>
              <option value={60}>1 小时</option>
            </select>
          </label>
          <label>
            长区间处理
            <select value={splitMode} onChange={(e) => setSplitMode(e.target.value as 'long' | 'split')}>
              <option value="long">保留长区间</option>
              <option value="split">按均匀假设拆分</option>
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={hideEst} onChange={(e) => setHideEst(e.target.checked)} />
            隐藏估算(图/表/导出口径一致)
          </label>
        </div>
      </header>

      <section className="panel">
        <h2>累计读数曲线(同一时间轴对照)</h2>
        {ROOMS.map((room) => (
          <Chart
            key={room}
            roomLabel={ROOM_LABEL[room]}
            model={models[room]}
            items={items[room]}
            domain={domain}
            win={win}
            onWindow={setWin}
            hideEst={hideEst}
            splitMode={splitMode}
            changedSegIds={new Set(changed[room])}
          />
        ))}
      </section>

      <WindowPanel
        win={win}
        rooms={stats ?? []}
        onClear={() => setWin(null)}
        onExport={() => {
          if (!win) return;
          exportWindowCsv(
            ROOMS.map((room) => ({
              label: ROOM_LABEL[room],
              segments: models[room].segments,
              items: items[room],
            })),
            win,
            { granularityMin: granularity, splitMode, hideEst },
          );
        }}
      />

      {(changed.A.length > 0 || changed.B.length > 0) && (
        <section className="panel changed-panel">
          <h2>本次修改影响的段</h2>
          {ROOMS.map((room) =>
            changed[room].length > 0 ? (
              <div key={room} className="changed-room">
                <strong>{ROOM_LABEL[room]}:</strong>
                {changed[room].map((id) => {
                  const seg = models[room].segments.find((s) => s.id === id);
                  if (!seg) return null;
                  return (
                    <button
                      key={id}
                      className="link"
                      onClick={() => {
                        setActiveRoom(room);
                        requestAnimationFrame(() => locate(`seg-${id}`));
                      }}
                    >
                      {new Date(seg.startMs).toLocaleString()} 起的段
                    </button>
                  );
                })}
              </div>
            ) : null,
          )}
        </section>
      )}

      <section className="panel">
        <h2>抄表记录(可编辑)</h2>
        <div className="tabs">
          {ROOMS.map((room) => (
            <button
              key={room}
              className={activeRoom === room ? 'tab active' : 'tab'}
              onClick={() => setActiveRoom(room)}
            >
              {ROOM_LABEL[room]}
            </button>
          ))}
        </div>
        <ReadingTable
          model={models[activeRoom]}
          onChange={updateReading}
          onDelete={deleteReading}
          onAdd={() => addReading(activeRoom)}
        />
      </section>

      <section className="panel">
        <h2>区间明细(相邻两笔的用量与平均功率)</h2>
        <SegmentList
          segments={models[activeRoom].segments}
          changedSegIds={new Set(changed[activeRoom])}
          onLocateRow={locateRow}
        />
      </section>

      <section className="panel">
        <h2>内置样例位置</h2>
        <ul className="samples">
          <li>相邻相等读数: 教室A 03-02 12:00~13:00(午休); 教室B 03-04 15:00~16:00(设备停机)</li>
          <li>跨天漏抄: 教室A 03-02 18:00 → 03-04 08:30; 教室B 03-02 20:00 → 03-03 21:00</li>
          <li>日期重复且数值不一致: 教室A 03-04 10:00(两条)</li>
          <li>读数倒退: 教室A 03-04 14:00(疑似笔误)</li>
          <li>换表: 教室A 03-05 09:30(新表从 0 起计)</li>
        </ul>
      </section>
    </div>
  );
}
