import './styles.css';
import { installDebugApi } from './debug';
import { Workbench } from './ui/Workbench';

/** 离线档案预览台入口：纯静态、无外部服务、无第三方运行时依赖。 */
function boot(): void {
  try {
    const workbench = new Workbench();
    installDebugApi(() => workbench.paneViews());
  } catch (error) {
    const app = document.getElementById('app');
    if (app) {
      app.innerHTML = '';
      const panel = document.createElement('div');
      panel.className = 'fatal-boot';
      panel.innerHTML =
        '<h1 style="font-size:20px;margin:0 0 10px">预览台启动失败</h1>' +
        '<p style="color:#475569;line-height:1.8"></p>';
      panel.querySelector('p')!.textContent =
        error instanceof Error ? error.message : String(error);
      app.appendChild(panel);
    }
    console.error('[archive-preview] boot failed', error);
  }
}

boot();
