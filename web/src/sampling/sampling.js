// 局部取样功能入口（只有用户打开开关时才会被 main.js 动态 import）。
// 本模块自身负责按需拉取全精度温度场 thermal-field.f32；
// 旧架构对照引擎也在这里按 ?engine=legacy 二次动态加载，默认快速路径不加载它。
import { createFastStrategy } from './fast-strategy.js';
import { unitSuffix } from '../palette.js';

export async function createSampling({ viewer, overlayCanvas, els, bench, engine, radius }) {
  const abort = new AbortController();
  let field;
  try {
    const url = new URL('../../data/thermal-field.f32', import.meta.url);
    const resp = await fetch(url, { signal: abort.signal });
    if (!resp.ok) throw new Error(`thermal-field.f32 HTTP ${resp.status}`);
    const buf = await resp.arrayBuffer();
    field = new Float32Array(buf);
    if (field.length !== viewer.meta.width * viewer.meta.height) {
      throw new Error('取样数值场长度与维度不符');
    }
  } catch (err) {
    abort.abort();
    throw err;
  }

  let strategy;
  if (engine === 'legacy') {
    const { createLegacyStrategy } = await import('./legacy-engine.js');
    const skipCompute = new URLSearchParams(location.search).get('compute') === 'none';
    strategy = createLegacyStrategy({
      viewer, overlayCanvas, els, bench, field, radius, skipCompute,
    });
  } else {
    strategy = createFastStrategy({ viewer, overlayCanvas, els, bench, field, radius });
  }

  let mounted = false;
  return {
    mount() {
      if (mounted) return;
      mounted = true;
      strategy.mount();
      els.stageHint?.classList.add('is-hidden');
    },
    setRadius(r) { strategy.setRadius(r); },
    rerender() { strategy.rerender(); },
    getState() { return strategy.getState(); },
    dispose() {
      // 让任何未完成的 fetch 失效；策略移除监听与画布。
      abort.abort();
      strategy.dispose();
      if (!mounted) return;
      els.readoutValue.textContent = '—';
      els.readoutUnit.textContent = unitSuffix(viewer.state.unit);
      els.readoutCoord.textContent = '坐标 —';
      for (const [v, u, c] of [
        [els.extMaxValue, els.extMaxUnit, els.extMaxCoord],
        [els.extMinValue, els.extMinUnit, els.extMinCoord],
        [els.extAvgValue, els.extAvgUnit, els.extAvgCoord],
      ]) {
        v.textContent = '—';
        u.textContent = els.readoutUnit.textContent;
        c.textContent = '—';
      }
      els.readoutCard.classList.remove('is-active');
      els.stageHint?.classList.remove('is-hidden');
    },
  };
}
