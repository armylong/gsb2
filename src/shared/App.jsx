// App 外壳：variant = 'eager' | 'lazy'。两版 SSR 输出的正文 DOM 完全一致，
// 差异仅在激活时机：eager 首屏入口直接注水整棵树；lazy 首屏只发静态 HTML，
// 点击/深链时由独立 island chunk 再对 #root 整体注水（同一组件树，节点可复用）。
import Article from './Article.jsx';
import RiskIsland from './RiskIsland.jsx';

export default function App({ variant }) {
  return (
    <main className={`page page-${variant}`}>
      <div className="variant-banner" data-variant={variant}>
        当前版本：{variant === 'eager' ? '对照版 · 首屏激活全部功能' : '延迟版 · 交互块代码与正文分开'}
      </div>
      <Article riskSlot={<RiskIsland />} />
    </main>
  );
}
