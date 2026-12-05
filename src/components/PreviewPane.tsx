import { Fragment, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ExhibitionState, ProfileId } from '../types';
import { defaultWideSpec, defaultNarrowSpec } from '../data/sample';
import {
  resolveDrop,
  getGroup,
  diffOrders,
  isPinnedGroup,
  clamp,
  type DropResolution,
} from '../lib/model';
import type { LocateRequest } from '../lib/model-types';
import { GroupCard } from './GroupCard';
import { WarnIcon } from './icons';

interface ActiveDrag {
  groupId: string;
  x: number;
  y: number;
  width: number;
  gap: number;
  blocked: boolean;
  message?: string;
}

interface PreviewPaneProps {
  profileId: ProfileId;
  state: ExhibitionState;
  selectedId: string | null;
  selectionSource: ProfileId | null;
  locate: LocateRequest | null;
  wideFrameWidth: number;
  onFrameWidthChange: (w: number) => void;
  onSelect: (groupId: string, profileId: ProfileId) => void;
  onCommitDrop: (profileId: ProfileId, groupId: string, rawGap: number) => void;
  onMoveAdjacent: (profileId: ProfileId, groupId: string, dir: -1 | 1) => void;
  onSpanStep: (profileId: ProfileId, groupId: string, delta: number) => void;
  onDragStartBlocked: (message: string) => void;
}

export function PreviewPane(props: PreviewPaneProps) {
  const {
    profileId,
    state,
    selectedId,
    selectionSource,
    locate,
    wideFrameWidth,
    onFrameWidthChange,
    onSelect,
    onCommitDrop,
    onMoveAdjacent,
    onSpanStep,
    onDragStartBlocked,
  } = props;

  const profile = state[profileId];
  const listRef = useRef<HTMLDivElement | null>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const flashTimer = useRef<number | null>(null);
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);

  const diffMap = new Map(diffOrders(state, profileId).map((d) => [d.groupId, d]));

  const setCardRef = (groupId: string) => (el: HTMLElement | null) => {
    if (el) cardEls.current.set(groupId, el);
    else cardEls.current.delete(groupId);
  };

  // 审计/外部定位: 滚动到目标组并闪烁
  const locateNonce = locate?.nonce ?? 0;
  const locateProfile = locate?.profileId;
  const locateGroup = locate?.groupId;
  useEffect(() => {
    if (!locate || locateProfile !== profileId || !locateGroup) return;
    const el = cardEls.current.get(locateGroup);
    setFlashId(locateGroup);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashId(null), 2000);
    const raf = requestAnimationFrame(() => {
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return () => cancelAnimationFrame(raf);
    // 只响应新的定位请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locateNonce]);

  // 另一边选择同步: 选中来自另一个面板时, 把本面板滚动到同一组
  useEffect(() => {
    if (!selectedId || selectionSource !== undefined && selectionSource === profileId) return;
    const el = cardEls.current.get(selectedId);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selectionSource]);

  useEffect(() => {
    return () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
      document.body.classList.remove('is-dragging');
    };
  }, []);

  // ------------------------------------------------------------------ 拖拽
  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLElement>, groupId: string) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a, [data-no-drag]')) return;

    if (isPinnedGroup(state, profileId, groupId)) {
      const g = getGroup(state, groupId);
      onDragStartBlocked(`《${g?.title ?? groupId}》含锁定封面, 固定在宽屏首位, 不能拖动; 其他组拖到最前时会自动吸附到它之后的最近位置。`);
      return;
    }

    const sourceRect = cardEls.current.get(groupId)?.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    let latest: DropResolution | null = null;

    const hitGap = (clientY: number): number => {
      const cards = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>('[data-slot-group]') ?? [],
      );
      for (let i = 0; i < cards.length; i += 1) {
        const r = cards[i].getBoundingClientRect();
        if (clientY < r.top + r.height / 2) return i;
      }
      return cards.length;
    };

    const suppressNextClick = () => {
      const suppress = (clickEv: MouseEvent) => {
        clickEv.stopPropagation();
        clickEv.preventDefault();
        window.removeEventListener('click', suppress, true);
      };
      window.addEventListener('click', suppress, true);
    };

    const cancelDrag = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', cancelDrag);
      window.removeEventListener('keydown', onKeyCancel, true);
      document.body.classList.remove('is-dragging');
      setDrag(null);
    };

    const onKeyCancel = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') cancelDrag();
    };

    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        started = true;
        document.body.classList.add('is-dragging');
        suppressNextClick();
        window.addEventListener('keydown', onKeyCancel, true);
      }
      const rawGap = hitGap(ev.clientY);
      const res = resolveDrop(state, profileId, groupId, rawGap);
      latest = res;
      setDrag({
        groupId,
        x: ev.clientX,
        y: ev.clientY,
        width: sourceRect?.width ?? 380,
        gap: res.gap,
        blocked: res.blocked,
        message: res.message,
      });
    };

    const finishDrag = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', cancelDrag);
      window.removeEventListener('keydown', onKeyCancel, true);
      document.body.classList.remove('is-dragging');
      if (started && latest) {
        onCommitDrop(profileId, groupId, latest.rawIndicator);
      }
      setDrag(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', cancelDrag);
  };

  const dragGroup = drag ? getGroup(state, drag.groupId) : undefined;
  const dragSpec = drag ? profile.specs[drag.groupId] ?? (profileId === 'wide' ? defaultWideSpec(dragGroup!) : defaultNarrowSpec()) : null;

  // 浮层以指针为中心, 但靠近视口左右边缘时钳制, 避免真实卡片被裁掉
  let ghostX = 0;
  if (drag) {
    const halfW = drag.width / 2;
    if (drag.width + 24 >= window.innerWidth) ghostX = window.innerWidth / 2;
    else ghostX = clamp(drag.x, halfW + 12, window.innerWidth - halfW - 12);
  }

  return (
    <section className={`preview-pane preview-pane--${profileId}`} aria-label={profile.name}>
      <div className="pane-head">
        <div className="pane-head__titles">
          <span className={`pane-dot pane-dot--${profileId}`} />
          <h2>{profile.name}</h2>
          <span className="pane-tag">
            {profileId === 'wide' ? '12 栅格 · 可调列宽 / 封面' : '窄屏 · 默认浏览顺序'}
          </span>
        </div>
        {profileId === 'wide' && (
          <label className="frame-width">
            <span>预览宽度</span>
            <input
              type="range"
              min={480}
              max={1280}
              step={10}
              value={wideFrameWidth}
              onChange={(e) => onFrameWidthChange(Number(e.target.value))}
              aria-label="宽屏预览框模拟宽度"
              data-focus-key="frame-width-slider:wide"
              data-focus-label="宽屏预览宽度滑块"
            />
            <span className="frame-width__value">{wideFrameWidth}px</span>
          </label>
        )}
      </div>

      <div className={`pane-body ${profileId === 'narrow' ? 'phone-bezel' : ''}`}>
        <div
          className={profileId === 'wide' ? 'wide-frame' : 'narrow-screen'}
          style={profileId === 'wide' ? { maxWidth: wideFrameWidth } : undefined}
        >
          <div className="group-list" ref={listRef} role="list" aria-label={`${profile.name}中的组顺序`}>
            {profile.order.map((groupId, i) => {
              const group = getGroup(state, groupId);
              if (!group) return null;
              const spec =
                profile.specs[groupId] ?? (profileId === 'wide' ? defaultWideSpec(group) : defaultNarrowSpec());
              const diff = diffMap.get(groupId);
              const isSource = drag?.groupId === groupId;
              return (
                <Fragment key={groupId}>
                  {drag && drag.gap === i && (
                    <DropLine blocked={drag.blocked} message={drag.blocked ? drag.message : undefined} />
                  )}
                  <GroupCard
                    cardRef={setCardRef(groupId)}
                    profileId={profileId}
                    group={group}
                    spec={spec}
                    index={i}
                    total={profile.order.length}
                    selected={selectedId === groupId}
                    flash={flashId === groupId}
                    dimmed={Boolean(isSource)}
                    movedDelta={diff?.delta ?? null}
                    onSelect={onSelect}
                    onHeaderPointerDown={handleHeaderPointerDown}
                    onMoveAdjacent={(gid, dir) => onMoveAdjacent(profileId, gid, dir)}
                    onSpanStep={(gid, delta) => onSpanStep(profileId, gid, delta)}
                  />
                </Fragment>
              );
            })}
            {drag && drag.gap === profile.order.length && (
              <DropLine blocked={drag.blocked} message={drag.blocked ? drag.message : undefined} />
            )}
          </div>
          {profile.order.length === 0 && <div className="pane-empty">这个版面还没有组</div>}
        </div>
      </div>

      {drag && dragGroup && dragSpec && createPortal(
        <div
          className="drag-ghost-layer"
          style={{ transform: `translate3d(${ghostX}px, ${drag.y}px, 0)` }}
          aria-hidden="true"
        >
          <div className="drag-ghost" style={{ width: drag.width }}>
            <GroupCard
              profileId={profileId}
              group={dragGroup}
              spec={dragSpec}
              index={profile.order.indexOf(drag.groupId)}
              total={profile.order.length}
              selected={false}
              flash={false}
              dimmed={false}
              ghost
            />
            <div className={`drag-hint ${drag.blocked ? 'drag-hint--warn' : ''}`}>
              {drag.blocked && <WarnIcon size={14} />}
              <span>{drag.message ?? `松开, 把《${dragGroup.title}》放到指示位置`}</span>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}

function DropLine({ blocked, message }: { blocked: boolean; message?: string }) {
  return (
    <div className={`drop-line ${blocked ? 'drop-line--snap' : ''}`} role="presentation">
      <span className="drop-line__bar" />
      <span className="drop-line__label">
        {blocked ? '最近可放位置' : '放置位置'}
      </span>
      {blocked && message ? <span className="drop-line__msg">{message}</span> : null}
    </div>
  );
}
