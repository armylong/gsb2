// 预渲染入口（仅 Node 侧使用）：输出两版页面的静态 HTML
import { renderToString } from 'react-dom/server';
import App from '../src/shared/App.jsx';

export function renderEager() {
  return renderToString(<App variant="eager" />);
}

export function renderLazy() {
  return renderToString(
    <App
      variant="lazy"
    />,
  );
}
