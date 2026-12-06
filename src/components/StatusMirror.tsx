import type { Announcement } from '../announcer/types';

interface Props {
  politeItems: Announcement[];
  assertiveItems: Announcement[];
}

const regionText = new Map<Announcement['region'], string>([
  ['polite', '普通状态区域 · polite'],
  ['assertive', '紧急状态区域 · alert'],
]);

/**
 * 画面上能看到的状态区域镜像。
 * 标记 aria-hidden：真正给读屏的内容由 LiveRegions 承担，避免读两遍。
 */
export function StatusMirror({ politeItems, assertiveItems }: Props) {
  return (
    <section className="card" aria-label="状态区域画面镜像">
      <h2>状态区域（画面可见）</h2>
      <p className="hint">
        下方是两个真实 live region 的可视化镜像；读屏实际监听的区域在屏幕外，结构一致。
      </p>
      <div className="mirror-grid">
        <MirrorCard
          title={regionText.get('polite')!}
          items={politeItems}
          tone="polite"
        />
        <MirrorCard
          title={regionText.get('assertive')!}
          items={assertiveItems}
          tone="assertive"
        />
      </div>
    </section>
  );
}

function MirrorCard({
  title,
  items,
  tone,
}: {
  title: string;
  items: Announcement[];
  tone: 'polite' | 'assertive';
}) {
  const latest = items[items.length - 1];
  return (
    <div className={`mirror mirror--${tone}`} aria-hidden="true">
      <h3>{title}</h3>
      <div className={`mirror__latest mirror__latest--${tone}`}>
        {latest ? latest.text : '（暂无消息）'}
      </div>
      <ul className="mirror__history">
        {items
          .slice()
          .reverse()
          .map((item) => (
            <li key={item.id}>
              <span className="mirror__time">{formatTime(item.at)}</span>
              <span>{item.text}</span>
              {item.mergedCount > 1 && (
                <span className="badge">合并 ×{item.mergedCount}</span>
              )}
            </li>
          ))}
      </ul>
    </div>
  );
}

function formatTime(d: Date): string {
  return d.toLocaleTimeString('zh-CN', { hour12: false }) +
    '.' + String(d.getMilliseconds()).padStart(3, '0');
}
