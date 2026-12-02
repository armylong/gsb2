import { useEffect, useMemo, useRef } from 'react';
import { ALL_CARDS, GROUPS, getCard } from '../data';
import { useGallery, useManagerVersion } from '../context';
import { useImageResource } from '../hooks/useImageResource';
import type { SlotSnapshot } from '../loadManager';

interface Props {
  cardId: string;
  onClose: () => void;
}

export function DetailModal({ cardId, onClose }: Props) {
  const { manager, dataSaver, openDetail } = useGallery();
  useManagerVersion(manager);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const card = getCard(cardId);
  const group = GROUPS.find((g) => g.cards.some((c) => c.id === cardId));
  const globalIndex = ALL_CARDS.findIndex((c) => c.id === cardId);
  const prev = ALL_CARDS[globalIndex - 1] ?? null;
  const next = ALL_CARDS[globalIndex + 1] ?? null;

  const detailHolder = `detail:${cardId}`;
  const low = useImageResource(cardId, 'low', 'detail', true, detailHolder, '详情打开：低清样片立即查看');
  const high = useImageResource(cardId, 'high', 'detail', !dataSaver, detailHolder, '详情大图：高清优先于预取');

  // 预取邻居高清，优先级排在当前详情之后
  const prefetchIds = useMemo(() => [prev?.id, next?.id].filter(Boolean) as string[], [prev, next]);

  // 焦点落在弹层内，Tab 循环，Esc 关闭
  useEffect(() => {
    closeBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowLeft' && prev) {
        e.preventDefault();
        openDetail(prev.id);
      }
      if (e.key === 'ArrowRight' && next) {
        e.preventDefault();
        openDetail(next.id);
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          'button, [href], [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, prev, next, openDetail]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-panel"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${card.title} 详情`}
      >
        <div className="modal-header">
          <div>
            <h2>{card.title}</h2>
            <p className="modal-sub">
              {group?.label} · 编号 {card.id} · 原始比例 {card.width}×{card.height}
            </p>
          </div>
          <button type="button" className="ghost-btn" ref={closeBtnRef} onClick={onClose}>
            关闭 Esc
          </button>
        </div>

        <div className="modal-body" style={{ aspectRatio: `${card.width} / ${card.height}` }}>
          {low.data && (
            <img className="modal-img modal-img-low" src={low.data.dataUrl} alt={`${card.title} 低清`} />
          )}
          {high.data && (
            <img className="modal-img modal-img-high" src={high.data.dataUrl} alt={`${card.title} 高清`} />
          )}
          {!low.data && <div className="skeleton skeleton-modal is-loading" />}

          <div className="modal-status">
            <StatusLine title="低清" state={low.slot} onRetry={low.retry} />
            {!dataSaver && <StatusLine title="高清" state={high.slot} onRetry={high.retry} />}
            {dataSaver && <p className="status-line muted">省流模式：详情也只显示低清，高清请求已被拦截</p>}
          </div>
        </div>

        <div className="modal-footer">
          <div className="nav-buttons">
            <button type="button" className="ghost-btn" disabled={!prev} onClick={() => prev && openDetail(prev.id)}>
              ← 上一张 {prev ? prev.id : ''}
            </button>
            <button type="button" className="ghost-btn" disabled={!next} onClick={() => next && openDetail(next.id)}>
              下一张 {next ? next.id : ''} →
            </button>
          </div>
          <div className="prefetch-note">
            {dataSaver
              ? '省流中：不预取邻居高清'
              : `后台预取邻居高清（排在当前详情之后）：${prefetchIds.join('、') || '无'}`}
          </div>
        </div>

        {!dataSaver && <PrefetchRow ids={prefetchIds} currentCardId={cardId} />}
      </div>
    </div>
  );
}

function StatusLine({
  title,
  state,
  onRetry,
}: {
  title: string;
  state: SlotSnapshot;
  onRetry: () => void;
}) {
  const label: Record<string, string> = {
    idle: '待加载',
    queued: '排队中',
    loading: '传输中',
    loaded: state.fromCache ? '缓存命中' : '已完成',
    error: '加载失败',
    cancelled: '已取消',
  };
  return (
    <p className={`status-line status-${state.phase}`}>
      <strong>{title}</strong>
      <span>{label[state.phase] ?? state.phase}</span>
      <span className="status-reason">{state.reason}</span>
      {state.error && <span className="status-error">{state.error}</span>}
      {state.phase === 'error' && (
        <button type="button" className="mini-btn" onClick={onRetry}>
          只重试这一张
        </button>
      )}
    </p>
  );
}

function PrefetchRow({ ids, currentCardId }: { ids: string[]; currentCardId: string }) {
  const { manager } = useGallery();
  useManagerVersion(manager);
  return (
    <div className="prefetch-row">
      <span className="prefetch-title">邻居预取状态：</span>
      {ids.map((id) => (
        <PrefetchItem key={id} id={id} currentCardId={currentCardId} />
      ))}
    </div>
  );
}

function PrefetchItem({ id, currentCardId }: { id: string; currentCardId: string }) {
  const { manager, batchId } = useGallery();
  useManagerVersion(manager);
  const holder = `prefetch:${currentCardId}:${id}`;
  const res = useImageResource(id, 'high', 'prefetch', true, holder, `详情预取 ${id} 的高清，优先级低于当前卡片`);

  const name = manager.resourceNameFor(id, 'high');
  const cached = name ? manager.getCache(id, batchId, 'high', name) : undefined;
  const phase = cached ? 'loaded' : res.slot.phase;

  return (
    <span className={`prefetch-chip chip-${phase}`}>
      {id} · {phase === 'loaded' ? '已就绪' : phase === 'queued' ? `排队${res.slot.queueAhead ? `(前${res.slot.queueAhead})` : ''}` : phase === 'loading' ? '传输中' : phase === 'error' ? '失败' : phase}
    </span>
  );
}
