// 对照版入口：React + ReactDOM + 全部页面组件在首屏一次性下载、编译、执行、注水。
import { hydrateRoot } from 'react-dom/client';
import App from '../shared/App.jsx';
import '../shared/styles.css';

performance.mark('entry:eval-start');

// #root 内是构建时预渲染的同一份正文 DOM，hydrateRoot 复用而非替换
hydrateRoot(document.getElementById('root'), <App variant="eager" />);

performance.mark('entry:hydrate-commit');
requestAnimationFrame(() => performance.mark('entry:first-frame-after-hydrate'));
