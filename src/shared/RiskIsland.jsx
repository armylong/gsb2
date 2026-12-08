// 交互块：风险解释。SSR 首屏输出折叠态静态 HTML，激活后接管展开/折叠、
// 深链（#sec-risk）、bfcache 恢复，并兑现内联排队脚本记录的最早一次点击。
import { useEffect, useRef, useState } from 'react';
import { WARNING } from './warning.js';

const RISK_HASH = '#sec-risk';

export default function RiskIsland() {
  const risk = WARNING.risk;
  const toggleRef = useRef(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const root = document.getElementById('root');
    const toggle = toggleRef.current;

    // 1) 兑现内联排队脚本捕获的最早一次点击 / 深链意图，只展开一次
    const queue = window.__riskQueue || [];
    const queuedClick = queue.some((item) => item.type === 'click');
    const wantsOpen = location.hash === RISK_HASH || queuedClick;
    if (wantsOpen) {
      setExpanded(true);
      // 排队/深链兑现时同样留下可收藏定位
      if (location.hash !== RISK_HASH) {
        history.replaceState(null, '', RISK_HASH);
      }
      requestAnimationFrame(() => performance.mark('island:expanded'));
    }

    root.dataset.hydrated = 'true';
    document.documentElement.removeAttribute('data-risk-busy');
    performance.mark('island:hydrated');

    if (queuedClick && toggle) {
      // 加载完成后兑现点击：焦点还给触发按钮
      toggle.focus();
    } else if (location.hash === RISK_HASH && toggle) {
      toggle.focus();
    }
    window.__riskQueue = [];

    const onHashChange = () => {
      if (location.hash === RISK_HASH) {
        setExpanded(true);
        toggleRef.current?.focus();
      } else {
        setExpanded(false);
      }
    };
    window.addEventListener('hashchange', onHashChange);

    // 2) bfcache 返回：展开状态随 JS 堆保留，这里只校正焦点与 hash 一致性
    const onPageShow = (event) => {
      if (!event.persisted) return;
      performance.mark('island:bfcache-restore');
      if (location.hash === RISK_HASH) {
        setExpanded(true);
        toggleRef.current?.focus();
      }
    };
    window.addEventListener('pageshow', onPageShow);

    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  const onToggle = () => {
    setExpanded((prev) => {
      const next = !prev;
      if (next) {
        // 用 replaceState 留下可收藏定位，不污染历史栈
        if (location.hash !== RISK_HASH) history.replaceState(null, '', RISK_HASH);
      } else if (location.hash === RISK_HASH) {
        history.replaceState(null, '', location.pathname + location.search);
      }
      return next;
    });
  };

  return (
    <section id="sec-risk" className="warning-section risk-island" data-risk-island>
      <h2>{risk.tag}</h2>
      <p>{risk.intro}</p>
      <button
        ref={toggleRef}
        type="button"
        className="risk-toggle"
        data-risk-toggle
        aria-expanded={expanded ? 'true' : 'false'}
        aria-controls="risk-panel"
        onClick={onToggle}
      >
        {expanded ? '收起风险解释' : '展开风险解释'}
      </button>
      <div
        id="risk-panel"
        className="risk-panel"
        data-risk-panel
        hidden={!expanded}
        role="region"
        aria-label="风险解释明细"
      >
        {risk.items.map((item) => (
          <div key={item.name} className="risk-item">
            <h3>{item.name}</h3>
            <p className="risk-rating">
              发生可能性：<strong>{item.likelihood}</strong> ｜ 后果严重度：
              <strong>{item.severity}</strong>
            </p>
            <p>{item.detail}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
