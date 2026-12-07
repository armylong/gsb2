import { memo } from 'react';
import type { CardData, CardRect } from '../types';
import { categoryColor } from '../data/generateCards';

interface CardItemProps {
  card: CardData;
  rect: CardRect;
  selected: boolean;
  /** 拖框进行中的临时选中态（松手才落定） */
  marqueePreview: boolean;
  focused: boolean;
  onClickCard: (e: React.MouseEvent, id: number) => void;
  onToggleOne: (id: number) => void;
}

function CardItemInner({
  card,
  rect,
  selected,
  marqueePreview,
  focused,
  onClickCard,
  onToggleOne,
}: CardItemProps) {
  const color = categoryColor(card.category);
  return (
    <div
      id={`gallery-card-${card.id}`}
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      className={`card ${selected ? 'is-selected' : ''} ${marqueePreview ? 'is-marquee' : ''} ${
        focused ? 'is-focused' : ''
      }`}
      style={{ transform: `translate(${rect.x}px, ${rect.y}px)`, width: rect.w, height: rect.h }}
      onMouseDown={(e) => {
        // 阻止从卡片上发起原生文本/图片拖拽，卡片点击不启动框选
        e.stopPropagation();
      }}
      onClick={(e) => onClickCard(e, card.id)}
      title={card.title}
    >
      <div
        className="card__thumb"
        style={{
          height: card.innerHeight,
          background: `linear-gradient(135deg, ${color}, ${color}99)`,
        }}
      >
        <span className="card__no">{card.id}</span>
        <button
          type="button"
          className="card__check"
          aria-label={`单独切换 ${card.id} 的选择`}
          // 单项操作：点圆圈只切这一张，不触发整卡点击语义
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onToggleOne(card.id);
          }}
        >
          {selected ? '✓' : ''}
        </button>
      </div>
      <div className="card__meta">
        <span className="card__tag" style={{ background: color }}>
          {card.category}
        </span>
        <p className="card__title">{card.title}</p>
      </div>
    </div>
  );
}

export const CardItem = memo(CardItemInner);
