import './styles.css';
import { mountLabPage } from './lab-page';
import { perfMark } from './perf';

// 优化版入口：读数页代码独立；手册通过动态 import 成为独立 chunk。
perfMark('lab:entry:start');

const root = document.getElementById('app');
if (!root) throw new Error('#app root element not found');

mountLabPage(root, {
  variant: 'lazy',
  loadManual: () => import('./manual'),
});
