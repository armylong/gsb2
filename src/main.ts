/** Entry point. */
import './main.css';
import { createApp } from './app/App';

const root = document.getElementById('app');
if (!root) throw new Error('#app 容器缺失');
createApp(root);
