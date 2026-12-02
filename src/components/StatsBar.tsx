import { useGallery, useManagerVersion } from '../context';

export function StatsBar() {
  const { manager } = useGallery();
  useManagerVersion(manager);
  const stats = manager.getStats();

  const items: Array<[string, number, string]> = [
    ['排队', stats.queued, 'stat-queued'],
    ['传输中', stats.inflight, 'stat-inflight'],
    ['已缓存', stats.cached, 'stat-cached'],
    ['完成', stats.completed, 'stat-done'],
    ['失败', stats.errors, 'stat-error'],
    ['取消', stats.cancelled, 'stat-cancel'],
    ['过期丢弃', stats.staleDropped, 'stat-stale'],
  ];

  return (
    <section className="stats-bar" aria-label="加载统计">
      {items.map(([label, value, cls]) => (
        <div key={label} className={`stat ${cls}`}>
          <span className="stat-value">{value}</span>
          <span className="stat-label">{label}</span>
        </div>
      ))}
    </section>
  );
}
