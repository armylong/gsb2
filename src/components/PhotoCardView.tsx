import { useGallery, useManagerVersion } from '../context';
import { useInView } from '../hooks/useInView';
import { useImageResource } from '../hooks/useImageResource';
import type { PhotoCard as PhotoCardModel } from '../types';

const PHASE_LABEL: Record<string, string> = {
  idle: '待加载',
  queued: '排队中',
  loading: '加载中',
  loaded: '已完成',
  error: '失败',
  cancelled: '已取消',
};

const TRAIT_LABEL: Record<string, string> = {
  'fail-recover': '先失败后恢复',
  'very-slow': '回得极慢',
  renamed: '资源已改名',
};

interface Props {
  card: PhotoCardModel;
  groupId: string;
}

export function PhotoCardView({ card, groupId }: Props) {
  const { manager, openDetail, dataSaver } = useGallery();
  useManagerVersion(manager);
  const { ref, inView } = useInView<HTMLButtonElement>();

  const holder = `grid:${groupId}:${card.id}`;
  const low = useImageResource(card.id, 'low', 'grid', inView, holder, '进入浏览区域，先取低清样片');
  const high = useImageResource(card.id, 'high', 'grid', inView, holder, '低清之后排队等高清');

  const ratioStyle = { aspectRatio: `${card.width} / ${card.height}` };
  const showLow = low.data;
  const showHigh = high.data;

  return (
    <button
      ref={ref}
      type="button"
      className={`card phase-${low.slot.phase} high-${high.slot.phase}`}
      style={ratioStyle}
      onClick={() => openDetail(card.id)}
      aria-label={`${card.title}，状态：${PHASE_LABEL[low.slot.phase] ?? low.slot.phase}，按回车打开详情`}
    >
      <div className="card-media">
        {/* 骨架：尺寸由 aspect-ratio 固定，等待期间条目位置不会跳动 */}
        {!showLow && <div className={`skeleton ${low.slot.phase === 'loading' ? 'is-loading' : ''}`} />}
        {showLow && (
          <img
            className="img-low"
            src={showLow.dataUrl}
            alt={`${card.title} 低清样片`}
            width={showLow.width}
            height={showLow.height}
          />
        )}
        {showHigh && (
          <img
            className="img-high"
            src={showHigh.dataUrl}
            alt={`${card.title} 高清图`}
            width={showHigh.width}
            height={showHigh.height}
          />
        )}

        <div className="card-topbar">
          <span className="card-id">{card.id}</span>
          <span className={`badge badge-${low.slot.phase}`}>
            {PHASE_LABEL[low.slot.phase] ?? low.slot.phase}
            {low.slot.phase === 'queued' && low.slot.queueAhead > 0 ? ` · 前${low.slot.queueAhead}` : ''}
          </span>
        </div>

        {card.traits.length > 0 && (
          <div className="trait-row">
            {card.traits.map((t) => (
              <span key={t} className={`trait trait-${t}`}>
                {TRAIT_LABEL[t]}
              </span>
            ))}
          </div>
        )}

        {low.slot.phase === 'queued' && (
          <div className="card-hint">低清排队，前面还有 {low.slot.queueAhead} 个请求</div>
        )}
        {low.slot.phase === 'loading' && <div className="card-hint">低清传输中…</div>}

        {low.slot.phase === 'error' && (
          <div className="card-error" role="alert">
            <span>低清失败</span>
            <span
              role="button"
              tabIndex={0}
              className="retry-link"
              onClick={(e) => {
                e.stopPropagation();
                low.retry();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.stopPropagation();
                  low.retry();
                }
              }}
            >
              重试这一张
            </span>
          </div>
        )}

        {!dataSaver && (
          <div className="hd-indicator" title={high.slot.reason}>
            {high.slot.phase === 'queued' && `高清排队 · 前${high.slot.queueAhead}`}
            {high.slot.phase === 'loading' && '高清传输中'}
            {high.slot.phase === 'error' && (
              <span
                role="button"
                tabIndex={0}
                className="retry-link"
                onClick={(e) => {
                  e.stopPropagation();
                  high.retry();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.stopPropagation();
                    high.retry();
                  }
                }}
              >
                高清失败 · 重试
              </span>
            )}
            {high.slot.phase === 'cancelled' && '高清已取消'}
            {high.slot.phase === 'loaded' && (high.slot.fromCache ? '高清（缓存）' : '高清就绪')}
          </div>
        )}
        {dataSaver && <div className="hd-indicator hd-saver">省流：仅低清</div>}
      </div>
      <div className="card-caption">
        <span className="card-title">{card.title}</span>
        <span className="card-size">
          {card.width}×{card.height}
        </span>
      </div>
    </button>
  );
}
