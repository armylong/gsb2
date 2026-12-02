import { useEffect } from 'react';
import type { PhotoGroup } from '../types';
import { PhotoCardView } from './PhotoCardView';
import { useGallery } from '../context';

interface Props {
  group: PhotoGroup;
}

export function GroupSection({ group }: Props) {
  const { manager } = useGallery();

  // 切分组导致整个分组卸载：释放该组网格 holder，
  // 仍被详情 / 预取持有的条目不会被误取消
  useEffect(() => {
    return () => {
      manager.releaseHolderPrefix(
        `grid:${group.id}:`,
        `切换分组：分组 ${group.label} 离开页面，未在详情中使用的请求全部取消`,
      );
    };
  }, [manager, group.id, group.label]);

  return (
    <section className="group-section" aria-labelledby={`group-${group.id}`}>
      <header className="group-header">
        <h2 id={`group-${group.id}`}>{group.label}</h2>
        <span className="group-count">{group.cards.length} 张</span>
      </header>
      <div className="masonry">
        {group.cards.map((card) => (
          <PhotoCardView key={card.id} card={card} groupId={group.id} />
        ))}
      </div>
    </section>
  );
}
