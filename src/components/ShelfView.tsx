import { useEffect, useRef } from 'react';
import { useApp } from '../state/AppState';
import type { Book } from '../model/types';
import { formatCallNumber } from '../model/callNumber';
import { CallNumberView } from './CallNumberView';

interface ShelfViewProps {
  /** 需要高亮夹口的层与左右书 id（定位结果） */
  highlight?: { layerId: string; leftId: string | null; rightId: string | null } | null;
}

export function ShelfView({ highlight }: ShelfViewProps) {
  const { state, dispatch } = useApp();
  const sample = state.sample;
  const selectedRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [state.selectedBookId]);

  const bookById = (id: string): Book => sample.books.find((b) => b.id === id)!;
  const lowerBound = (layerIdx: number) =>
    layerIdx < sample.splits.length ? sample.splits[layerIdx].at : null;
  const upperBound = (layerIdx: number) =>
    layerIdx === 0 ? null : sample.splits[layerIdx - 1].at;

  return (
    <section className="shelf" aria-label="书架基准顺序与实际摆放">
      {sample.layers.map((layer, layerIdx) => {
        const ids = sample.placement[layer.id] ?? [];
        const up = upperBound(layerIdx);
        const low = lowerBound(layerIdx);
        return (
          <div className="shelf-layer" key={layer.id}>
            <header className="layer-head">
              <h3>{layer.name}</h3>
              <div className="layer-bounds">
                <span className="bound bound-low">
                  层首（{up ? `> ${formatCallNumber(up)}` : '最小号'}）
                </span>
                <span className="bound bound-high">
                  层尾（{low ? `≤ ${formatCallNumber(low)}` : '最大号'}）
                </span>
              </div>
            </header>

            <ol className="book-row">
              {ids.length === 0 && <li className="empty-layer">本层暂无书</li>}
              {ids.map((id) => {
                const book = bookById(id);
                const selected = state.selectedBookId === id;
                const isLeft =
                  highlight !== null &&
                  highlight?.layerId === layer.id &&
                  highlight.leftId === id;
                const isRight =
                  highlight !== null &&
                  highlight?.layerId === layer.id &&
                  highlight.rightId === id;
                const cls = [
                  'book-spine',
                  selected ? 'is-selected' : '',
                  isLeft ? 'is-gap-left' : '',
                  isRight ? 'is-gap-right' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <li key={id} className="book-slot">
                    {(isLeft || isRight) && <div className="gap-marker" aria-hidden />}
                    <button
                      ref={selected ? selectedRef : undefined}
                      type="button"
                      className={cls}
                      onClick={() =>
                        dispatch({ type: 'SELECT_BOOK', id: selected ? null : id })
                      }
                      title={`${book.title}（${formatCallNumber(book.call)}）`}
                    >
                      <span className="spine-title">{book.title}</span>
                      <span className="spine-call">
                        <CallNumberView call={book.call} />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })}
    </section>
  );
}
