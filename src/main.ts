import './style.css';
import { App } from './app';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const app = new App(canvas);
app.start();

// 仅用于本地自动化核对（无头脚本通过 window.__APP__ 触发）
declare global {
  interface Window {
    __APP__?: App;
  }
}
window.__APP__ = app;
