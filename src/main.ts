import './styles/main.css';
import { installGlobalErrorHandlers, recordError, getCapturedErrors, clearCapturedErrors } from './observability/error-capture';
import { diagnoseFault } from './features/diagnosis/diagnose';
import { renderDocumentDetail } from './features/docs/doc-renderer';
import { loadDiagnosisReport } from './features/diagnosis/report-loader';
import { MALFORMED_DOC } from './data/documents';
import { currentScenarioMeta } from './config/scenario-meta';
import { renderHome, renderDocs, renderDocDetail, renderWarranty, renderDiagnosis, renderAbout } from './ui/pages';
import { h } from './ui/dom';
import type { MedCapturedError } from './types';

/**
 * 应用启动：装配站点外壳、哈希路由与 window.__medAftersales 自动化/审计 API。
 * 六个构建场景加载的是同一份 main.ts，仅 __SCENARIO_ID__ 注入值不同。
 */

const NAV_ITEMS: Array<{ hash: string; label: string; match: (path: string) => boolean }> = [
  { hash: '#/', label: '首页', match: (p) => p === '/' },
  { hash: '#/docs', label: '文档库', match: (p) => p.startsWith('/docs') },
  { hash: '#/warranty', label: '保修查询', match: (p) => p.startsWith('/warranty') },
  { hash: '#/diagnosis', label: '故障诊断', match: (p) => p.startsWith('/diagnosis') },
  { hash: '#/about', label: '场景与合规', match: (p) => p.startsWith('/about') },
];

function parseHash(): { path: string; query: URLSearchParams } {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [path, queryString] = raw.split('?');
  return { path: path || '/', query: new URLSearchParams(queryString ?? '') };
}

function renderRoute(): void {
  const { path, query } = parseHash();
  const viewHost = document.getElementById('view-host');
  if (!viewHost) return;
  viewHost.replaceChildren();

  let view: HTMLElement;
  if (path === '/') view = renderHome();
  else if (path === '/docs') view = renderDocs(query.get('q') ?? undefined, query.get('cat') ?? undefined);
  else if (path.startsWith('/docs/')) view = renderDocDetail(path.slice('/docs/'.length));
  else if (path === '/warranty') view = renderWarranty();
  else if (path === '/diagnosis') view = renderDiagnosis();
  else if (path === '/about') view = renderAbout();
  else view = renderHome();

  viewHost.appendChild(view);
  updateNavActive(path);
  window.scrollTo({ top: 0 });
}

function updateNavActive(path: string): void {
  document.querySelectorAll<HTMLAnchorElement>('.nav-link').forEach((link) => {
    const hash = link.getAttribute('href') ?? '';
    const item = NAV_ITEMS.find((nav) => nav.hash === hash);
    link.classList.toggle('nav-active', Boolean(item?.match(path)));
  });
}

function buildShell(): void {
  const meta = currentScenarioMeta();
  const app = document.getElementById('app');
  if (!app) return;
  app.replaceChildren();

  const header = h('header', { class: 'site-header' }, [
    h('div', { class: 'header-inner' }, [
      h('a', { class: 'brand', href: '#/' }, [
        h('span', { class: 'brand-logo' }, ['康']),
        h('span', { class: 'brand-text' }, [
          h('strong', {}, ['康泰医疗']),
          h('small', {}, ['售后文档中心 · After-Sales Docs']),
        ]),
      ]),
      h('nav', { class: 'main-nav', 'aria-label': '主导航' },
        NAV_ITEMS.map((item) => h('a', { class: 'nav-link', href: item.hash }, [item.label])),
      ),
      h('span', { class: `header-scenario ${meta.compliant ? 'is-compliant' : 'is-risk'}`, title: meta.profile }, [
        meta.compliant ? '● 合规隔离版' : '● 泄漏对照版',
      ]),
    ]),
  ]);

  const main = h('main', { id: 'view-host', class: 'view-host' });

  const footer = h('footer', { class: 'site-footer' }, [
    h('div', { class: 'footer-inner' }, [
      h('p', {}, ['康泰医疗售后服务文档中心 —— 本地 Vite 多场景泄漏对照工程（教学演示，数据均为虚构）']),
      h('p', { class: 'footer-meta' }, [`构建场景：${meta.id} · 全部资源本地离线运行 · 审计工具见 audit/`]),
    ]),
  ]);

  app.append(header, main, footer);
}

/** 供 CDP 浏览器审计 / 端到端堆栈还原校验调用的控制 API */
function installAutomationApi(): void {
  const api: MedAftersalesApi = {
    getScenarioId: () => (typeof __SCENARIO_ID__ === 'string' ? __SCENARIO_ID__ : 'unknown'),
    getCaptured: () => getCapturedErrors(),
    clearCaptured: () => clearCapturedErrors(),
    trigger(kind) {
      if (kind === 'diagnose') {
        try {
          diagnoseFault('E-DIAG-001');
          // 理论上不会到达（该代码必然抛错）
          const ok = recordError(new Error('trigger diagnose 未按预期抛出'), 'sync');
          return ok;
        } catch (err) {
          return recordError(err, 'sync');
        }
      }
      if (kind === 'render') {
        try {
          renderDocumentDetail(MALFORMED_DOC);
          const ok = recordError(new Error('trigger render 未按预期抛出'), 'sync');
          return ok;
        } catch (err) {
          return recordError(err, 'sync');
        }
      }
      return loadDiagnosisReport('E-ASYNC-002')
        .then(() => recordError(new Error('trigger async 未按预期抛出'), 'promise'))
        .catch((err: unknown) => recordError(err, 'promise'));
    },
  };
  window.__medAftersales = api;
}

function bootstrap(): void {
  installGlobalErrorHandlers();
  buildShell();
  installAutomationApi();
  window.addEventListener('hashchange', renderRoute);
  renderRoute();
  // 标记应用就绪，CDP 探针可轮询
  document.documentElement.dataset.appReady = '1';
}

bootstrap();
