import type { Announcement } from '../announcer/types';

interface Props {
  politeItems: Announcement[];
  assertiveItems: Announcement[];
}

/**
 * 页面真实的无障碍状态区域。
 *
 * 关键点（也是给同事练习时要讲的部分）：
 * 1. 两个区域在首屏就存在于 DOM 中，屏幕阅读器在页面加载时即开始监听，
 *    后续只往里追加节点，不动态挂载区域本身；
 * 2. polite 区 role="status"（等价 aria-live="polite"），普通提示排队播报；
 * 3. assertive 区 role="alert"（等价 aria-live="assertive"），错误立即打断；
 * 4. 用列表逐条追加而不是替换同一个文本节点——相同文本来自不同操作时，
 *    新增节点仍会触发播报（部分读屏对“文本没变”的单节点会直接静音）；
 * 5. 视觉上移出屏幕但保留在可访问树里；画面上的对应内容由可见状态卡承担，
 *    可见卡标记 aria-hidden，避免同一句话读两遍；
 * 6. 全程不移动焦点，键盘焦点停留在触发按钮上。
 */
export function LiveRegions({ politeItems, assertiveItems }: Props) {
  return (
    <div className="sr-only" aria-hidden={false}>
      <div role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions">
        <ul>
          {politeItems.map((item) => (
            <li key={item.id}>{item.text}</li>
          ))}
        </ul>
      </div>
      <div role="alert" aria-atomic="false" aria-relevant="additions">
        <ul>
          {assertiveItems.map((item) => (
            <li key={item.id}>{item.text}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
