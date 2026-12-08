// 面板外壳：两个功能各自创建一块面板，但结构与焦点逻辑共用。
import { bump } from './probe.js';

bump('shared:panel');

let placeholderRemoved = false;

export function createPanel({ feature, title, subtitle, engineNote }) {
  const existing = document.querySelector(`.panel[data-feature="${feature}"]`);
  if (existing) return existing.__controller;

  if (!placeholderRemoved) {
    document.querySelector('[data-placeholder="empty"]')?.remove();
    placeholderRemoved = true;
  }

  const root = document.createElement('section');
  root.className = 'panel';
  root.dataset.feature = feature;
  root.dataset.status = 'loading';

  const head = document.createElement('div');
  head.className = 'panel-head';

  const heading = document.createElement('h2');
  heading.textContent = title;

  const sub = document.createElement('span');
  sub.className = 'sub';
  sub.textContent = subtitle;

  head.append(heading, sub);

  const body = document.createElement('div');
  body.className = 'panel-body';

  const status = document.createElement('p');
  status.className = 'panel-status';
  status.setAttribute('role', 'status');
  status.textContent = '正在按需加载功能代码…';

  const note = document.createElement('div');
  note.className = 'panel-status';
  note.textContent = engineNote || '';

  root.append(head, body, status);
  if (engineNote) body.append(note);

  document.getElementById('panels').append(root);

  const controller = {
    root,
    body,
    heading,
    setStatus(text, { ready = false, busy = false } = {}) {
      status.innerHTML = text;
      root.dataset.status = ready ? 'ready' : busy ? 'busy' : 'loading';
      if (ready) root.dataset.readyAt = String(Math.round(performance.now()));
    },
    focus() {
      root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    },
  };
  root.__controller = controller;
  return controller;
}
