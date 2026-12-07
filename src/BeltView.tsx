import React from 'react';
import type { CellId, ExitId, Frame, Lane, StepEvent } from './sim/types';
import { CELL_LABELS } from './sim/engine';
import { ACTION_LABELS, eventTone } from './format';

interface BeltProps {
  frame: Frame;
  tagOf: (id: string) => number;
  selectedBag: string | null;
  onSelectBag: (id: string | null) => void;
}

function BagChip(props: {
  id: string;
  tag: number;
  shape: 'entry' | 'belt' | 'trunk' | 'sort' | 'exit';
  selected?: boolean;
  jammed?: boolean;
  onSelect: (id: string | null) => void;
}) {
  const { id, tag, shape, selected, jammed, onSelect } = props;
  const tone = tag % 2 === 0 ? 'even' : 'odd';
  return (
    <button
      type="button"
      className={[
        'bag',
        `bag--${shape}`,
        `bag--${tone}`,
        selected ? 'bag--selected' : '',
        jammed ? 'bag--jammed' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={() => onSelect(selected ? null : id)}
      title={`牌号 ${tag}，走 ${tag % 2 === 0 ? 'E0' : 'E1'}（${id}）`}
    >
      <span className="bag__tag">{tag}</span>
      <span className="bag__route">{tag % 2 === 0 ? 'E0' : 'E1'}</span>
    </button>
  );
}

function cellClass(
  cell: CellId,
  frame: Frame,
  jamCellIds: Set<CellId>,
): string {
  const parts: string[] = ['cell'];
  if (cell === 'S') parts.push('cell--sort');
  if (cell === 'M0') parts.push('cell--merge');
  if (cell === 'E0' || cell === 'E1') parts.push('cell--exit');
  if (cell.startsWith('M')) parts.push('cell--trunk');
  if (jamCellIds.has(cell)) parts.push('cell--jam');
  if (frame.events.some((e) => e.action === 'moved' && (e.from === cell || e.to === cell))) {
    parts.push('cell--active');
  }
  if (frame.events.some((e) => e.action === 'stopped' && e.cell === cell)) {
    parts.push('cell--stalled');
  }
  if (frame.events.some((e) => e.action === 'inserted' && e.cell === cell)) {
    parts.push('cell--inserted');
  }
  return parts.join(' ');
}

function eventAt(frame: Frame, cell: CellId, bagId: string): StepEvent | undefined {
  return frame.events.find((e) => e.bagId === bagId && e.cell === cell);
}

function CellBox(props: {
  cell: CellId;
  frame: Frame;
  tagOf: (id: string) => number;
  selectedBag: string | null;
  onSelectBag: (id: string | null) => void;
  jamCellIds: Set<CellId>;
  jamBagIds: Set<string>;
}) {
  const { cell, frame, tagOf, selectedBag, onSelectBag, jamCellIds, jamBagIds } = props;
  const isExit = cell === 'E0' || cell === 'E1';
  const door = isExit ? frame.doors[cell as ExitId] : null;
  if (isExit && door && !door.open) {
    return (
      <div className={`${cellClass(cell, frame, jamCellIds)} cell--closed`}>
        <span className="cell__label">{CELL_LABELS[cell]}</span>
        <span className="cell__door">临时封闭</span>
        {door.openStepHint !== null && (
          <span className="cell__hint">第 {door.openStepHint} 步恢复</span>
        )}
      </div>
    );
  }

  const departedId = frame.departedThisStep[0];
  const departedHere =
    isExit && departedId && (tagOf(departedId) % 2 === 0 ? 'E0' : 'E1') === cell
      ? departedId
      : null;
  const occupant = displacedOccupant(frame, cell, departedHere);
  const event = occupant ? eventAt(frame, cell, occupant) : undefined;
  const shape = cell === 'S'
    ? 'sort'
    : isExit
      ? 'exit'
      : cell.startsWith('M')
        ? 'trunk'
        : cell.endsWith('0')
          ? 'entry'
          : 'belt';

  return (
    <div className={cellClass(cell, frame, jamCellIds)}>
      <span className="cell__label">{CELL_LABELS[cell]}</span>
      {isExit && door?.open && <span className="cell__door">畅通</span>}
      {occupant ? (
        <>
          <BagChip
            id={occupant}
            tag={tagOf(occupant)}
            shape={shape}
            selected={selectedBag === occupant}
            jammed={jamBagIds.has(occupant)}
            onSelect={onSelectBag}
          />
          {event?.action === 'stopped' && <span className="cell__flag">停住</span>}
          {isExit && <span className="cell__flag cell__flag--exit">本步离场</span>}
        </>
      ) : (
        <span className="cell__empty">{isExit ? '无行李' : '空'}</span>
      )}
    </div>
  );
}

function displacedOccupant(frame: Frame, cell: CellId, departedId: string | null): string | null {
  if (departedId) return departedId;
  return frame.cells[cell] ?? null;
}

export function BeltView(props: BeltProps) {
  const { frame, tagOf, selectedBag, onSelectBag } = props;
  const jamCellIds = new Set<CellId>();
  const jamBagIds = new Set<string>();
  for (const jam of frame.jams) {
    for (const l of jam.path) {
      jamCellIds.add(l.cell);
      jamBagIds.add(l.bagId);
    }
  }

  const lanes: Lane[] = ['A', 'B'];
  const laneCells = (lane: Lane): CellId[] =>
    [`${lane}0`, `${lane}1`, `${lane}2`, `${lane}3`] as CellId[];

  return (
    <div className="belt">
      {lanes.map((lane) => (
        <div key={lane} className={`belt__row belt__row--${lane}`}>
          <div className="belt__side">
            <span className={`side-dot side-dot--${lane}`} />
            {lane} 侧
          </div>
          <div className="belt__cells">
            {laneCells(lane).map((cell, index) => (
              <React.Fragment key={cell}>
                {index > 0 && <span className="belt__arrow">›</span>}
                <CellBox
                  cell={cell}
                  frame={frame}
                  tagOf={tagOf}
                  selectedBag={selectedBag}
                  onSelectBag={onSelectBag}
                  jamCellIds={jamCellIds}
                  jamBagIds={jamBagIds}
                />
              </React.Fragment>
            ))}
            <span className="belt__arrow belt__arrow--merge">↘</span>
            <span className="belt__merge-note">并入主干</span>
          </div>
        </div>
      ))}

      <div className="belt__row belt__row--trunk">
        <div className="belt__side">主干</div>
        <div className="belt__cells">
          <span className="belt__merge-note belt__merge-note--left">汇合口</span>
          {(['M0', 'M1', 'M2', 'S'] as CellId[]).map((cell, index) => (
            <React.Fragment key={cell}>
              {index > 0 && <span className="belt__arrow">›</span>}
              <CellBox
                cell={cell}
                frame={frame}
                tagOf={tagOf}
                selectedBag={selectedBag}
                onSelectBag={onSelectBag}
                jamCellIds={jamCellIds}
                jamBagIds={jamBagIds}
              />
            </React.Fragment>
          ))}
          <span className="belt__arrow">›</span>
          <span className="belt__sort-note">按牌号分拣</span>
        </div>
      </div>

      <div className="belt__row belt__row--exit">
        <div className="belt__side">出口</div>
        <div className="belt__cells belt__cells--exit">
          <CellBox
            cell="E0"
            frame={frame}
            tagOf={tagOf}
            selectedBag={selectedBag}
            onSelectBag={onSelectBag}
            jamCellIds={jamCellIds}
            jamBagIds={jamBagIds}
          />
          <span className="belt__sorter">
            <span>偶数牌 →</span>
            <span>奇数牌 →</span>
          </span>
          <CellBox
            cell="E1"
            frame={frame}
            tagOf={tagOf}
            selectedBag={selectedBag}
            onSelectBag={onSelectBag}
            jamCellIds={jamCellIds}
            jamBagIds={jamBagIds}
          />
        </div>
      </div>

      <div className="belt__queues">
        {lanes.map((lane) => (
          <div key={lane} className={`queue queue--${lane}`}>
            <span className="queue__title">
              {lane} 入口等待
              <span className={`side-dot side-dot--${lane}`} />
            </span>
            {frame.queues[lane].length === 0 && <span className="queue__empty">无</span>}
            {frame.queues[lane].map((id, index) => (
              <React.Fragment key={id}>
                {index > 0 && <span className="queue__arrow">,</span>}
                <BagChip
                  id={id}
                  tag={tagOf(id)}
                  shape="entry"
                  selected={selectedBag === id}
                  onSelect={onSelectBag}
                />
              </React.Fragment>
            ))}
            {frame.queues[lane].length > 0 && (
              <span className="queue__hint">左侧先进入</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function EventList(props: {
  frame: Frame;
  selectedBag: string | null;
  onSelectBag: (id: string | null) => void;
}) {
  const { frame, selectedBag, onSelectBag } = props;
  const visible = frame.events.filter((e) => !selectedBag || e.bagId === selectedBag);
  if (visible.length === 0) {
    return <p className="muted">本步没有行李动作。</p>;
  }
  return (
    <ul className="events">
      {visible.map((e, index) => (
        <li
          key={`${e.bagId}-${e.action}-${index}`}
          className={`events__row events__row--${eventTone(e)} ${
            selectedBag === e.bagId ? 'events__row--selected' : ''
          }`}
        >
          <button
            type="button"
            className="events__bag"
            onClick={() => onSelectBag(selectedBag === e.bagId ? null : e.bagId)}
          >
            <span className={`dot dot--${e.tag % 2 === 0 ? 'even' : 'odd'}`} />
            {e.tag} 号
          </button>
          <span className="events__action">{ACTION_LABELS[e.action]}</span>
          <span className="events__place">
            {e.action === 'moved' ? `${e.from} → ${e.to}` : e.cell ?? '入口队列'}
          </span>
          {e.reason ? (
            <span className="events__reason">{e.reason}</span>
          ) : (
            <span className="events__reason muted">{e.action === 'waiting' ? '入口格被占' : ''}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function JamPanel(props: {
  frame: Frame;
  tagOf: (id: string) => number;
  onSelectBag: (id: string | null) => void;
}) {
  const { frame, tagOf, onSelectBag } = props;
  if (frame.jams.length === 0) {
    return (
      <div className="jam jam--calm">
        <span className="jam__icon">✓</span>
        <span>
          本步没有出口封闭造成的堵链。
          {!frame.doors.E0.open || !frame.doors.E1.open
            ? ` 当前 ${frame.doors.E0.open ? '' : 'E0'}${!frame.doors.E0.open && !frame.doors.E1.open ? ' 与 ' : ''}${frame.doors.E1.open ? '' : 'E1'} 封闭，但尚未顶到支路。`
            : ''}
        </span>
      </div>
    );
  }
  return (
    <div className="jam">
      {frame.jams.map((jam) => (
        <div key={`${jam.rootBagId}-${jam.rootExit}`} className="jam__card">
          <p className="jam__text">{jam.rootText}</p>
          <div className="jam__path" aria-label="堵链：从出口向支路上游">
            {jam.path.map((link, index) => (
              <React.Fragment key={link.bagId}>
                {index > 0 && <span className="jam__arrow">←</span>}
                <button
                  type="button"
                  className={`jam__node ${
                    link.cell.startsWith('A')
                      ? 'jam__node--A'
                      : link.cell.startsWith('B')
                        ? 'jam__node--B'
                        : ''
                  }`}
                  onClick={() => onSelectBag(link.bagId)}
                >
                  <span className="jam__node-cell">{link.cell}</span>
                  <span className="jam__node-tag">{tagOf(link.bagId)} 号</span>
                </button>
              </React.Fragment>
            ))}
          </div>
          <span className="jam__footer">
            根因：{jam.rootExit} 封闭 · 堵塞已传到
            {jam.reachA ? ` A 侧 ${jam.reachA}` : ''}
            {jam.reachB ? ` B 侧 ${jam.reachB}` : ''}
            {!jam.reachA && !jam.reachB ? '主干部（未到支路）' : ''}
          </span>
        </div>
      ))}
    </div>
  );
}
