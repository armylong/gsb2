import './styles.css';
import { mountLabPage } from './lab-page';
// 对照版唯一的“写法差异”：静态引入整本手册 —— 该模块图会被 Rollup 合进首屏入口包。
import * as manualApi from './manual';
import { perfMark } from './perf';

perfMark('lab:entry:start');

const root = document.getElementById('app');
if (!root) throw new Error('#app root element not found');

mountLabPage(root, {
  variant: 'bundle-all',
  manualApi,
});
