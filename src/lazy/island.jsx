// 交互块 chunk：与正文代码分开，只有需要时才下载执行。
// 对包含静态正文的整个 #root 做注水：hydrateRoot 的组件树顶层必须是容器的子树，
// 不能把与容器同标签的组件挂到容器自身（会产生嵌套重复节点并重建 DOM）。
import { hydrateRoot } from 'react-dom/client';
import App from '../shared/App.jsx';

export function mountIsland() {
  const container = document.getElementById('root');
  if (!container) throw new Error('找不到挂载点 #root');
  if (container.dataset.hydrated === 'true') return;

  hydrateRoot(container, <App variant="lazy" />);
  container.dataset.hydrated = 'true';
  performance.mark('island:render-called');
}
