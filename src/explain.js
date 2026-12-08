// 说明页 / 手动路径入口：首屏只加载本模块与纯逻辑模块；
// 姿势预览相关的 trial/alignment/camera/sample 模块仅在点击明确动作后动态加载。
import { settings } from './store.js';
import { recommend } from './recommend.js';
import { paintResult } from './result-view.js';
import { mark } from './telemetry.js';

const $ = (id) => document.getElementById(id);

const form = $('manual-form');
const heightInput = $('input-height');
const distanceInput = $('input-distance');
const purposeRadios = document.querySelectorAll('input[name="manual-purpose"]');
const resultEl = $('manual-result');

function readForm() {
  const purpose = document.querySelector('input[name="manual-purpose"]:checked')?.value || 'full';
  return {
    heightCm: heightInput.value,
    distanceCm: distanceInput.value,
    purpose,
  };
}

function syncFormFromStore(s) {
  if (document.activeElement !== heightInput) heightInput.value = s.heightCm;
  if (document.activeElement !== distanceInput) distanceInput.value = s.distanceCm;
  purposeRadios.forEach((radio) => {
    radio.checked = radio.value === s.purpose;
  });
}

function renderManual() {
  const values = readForm();
  const result = recommend(values);
  paintResult(resultEl, result, { compact: false });
  return result;
}

// 初次渲染（默认值与 store 一致）
syncFormFromStore(settings.get());
renderManual();
mark('explain:ready', {
  hasCameraApi: typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia,
});

// 手动输入：实时出建议，同时把尺寸写入共享设置（进入试姿页时保持一致）
for (const input of [heightInput, distanceInput]) {
  input.addEventListener('input', () => {
    settings.update(
      { heightCm: heightInput.value, distanceCm: distanceInput.value },
      { source: 'manual-input' },
    );
    renderManual();
  });
}
purposeRadios.forEach((radio) => {
  radio.addEventListener('change', () => {
    settings.update({ purpose: radio.value }, { source: 'manual-purpose' });
    renderManual();
  });
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const values = readForm();
  settings.update(values, { source: 'manual-form' });
  const result = recommend(values);
  paintResult(resultEl, result, { compact: false });
  mark('manual:generate', {
    heightCm: result.input.heightCm,
    distanceCm: result.input.distanceCm,
    purpose: result.input.purpose,
    skuId: result.sku.id,
    skuName: result.sku.name,
    widthCm: result.sku.widthCm,
    heightCmOut: result.sku.heightCm,
    fit: result.fit.label,
  });
  resultEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

// 试姿页里修改尺寸后，回到说明页时表单与结果同步
settings.subscribe((s) => {
  syncFormFromStore(s);
  paintResult(resultEl, recommend(s), { compact: false });
});

// 明确发起动作：动态加载试姿控制器（姿势资源在此之前完全不加载）
let launching = false;
async function launch(entry) {
  if (launching) return;
  launching = true;
  mark('ui:entry-click', { entry });
  try {
    const { launchTrial } = await import('./trial.js');
    await launchTrial(entry);
  } catch (err) {
    mark('trial:load-error', { message: err?.message || String(err) });
    alert('试姿模块加载失败，请确认通过本地静态服务器访问本页面。');
  } finally {
    launching = false;
  }
}

document.addEventListener('click', (event) => {
  const actionEl = event.target.closest?.('#view-explain [data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  if (action === 'start-camera') {
    event.preventDefault();
    void launch('camera');
  } else if (action === 'start-sample') {
    event.preventDefault();
    void launch('sample');
  }
});
