// 右下角实时计数 HUD：按 DOM 中现存 photo-card 的状态汇总，
// 换批次后旧卡已移除，计数天然只反映当前视图。
import { getState } from './store.js';

const body = () => document.getElementById('hud-body');

export function updateHud(extra = {}) {
  const el = body();
  if (!el) return;
  const cards = [...document.querySelectorAll('photo-card')].map((c) => c.photoState);
  const total = cards.length;
  const started = cards.filter((c) => c.started).length;
  const loaded = cards.filter((c) => c.state === 'loaded').length;
  const errors = cards.filter((c) => c.state === 'error').length;
  const loading = cards.filter((c) => c.state === 'loading').length;
  const displayed = cards.filter((c) => c.displayed).length;
  const fetchedNotShown = started - displayed;
  const lines = [
    `view=${getState().view} strategy=${getState().strategy}`,
    extra.phase ? `phase=${extra.phase}` : '',
    `cards=${total}`,
    `requested(startLoad)=${started}`,
    `loading=${loading} loaded=${loaded} error=${errors}`,
    `entered-viewport=${displayed}`,
    `fetched-but-not-shown=${Math.max(0, fetchedNotShown)}`,
    extra.token ? `renderToken=${extra.token}` : '',
  ].filter(Boolean);
  el.textContent = lines.join('\n');
}

setInterval(updateHud, 400);
