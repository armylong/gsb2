// 放大功能：动态 import 后才执行。
// 依赖：pica（高质量缩放） + 共享的标本加载/面板/格式化。
import { createPanel } from '../shared/panel.js';
import { loadSpecimen } from '../shared/specimen.js';
import { bump } from '../shared/probe.js';
import { formatMs } from '../shared/format.js';
import * as picaModule from '#pica';
import { recordPicaModule } from '../shared/pica-registry.js';

// 运行时证据：记录这一次拿到的模块命名空间对象。
// 若两个功能各自打包了一份库，两个命名空间对象不会相等。
recordPicaModule('zoom', picaModule);

bump('feature:zoom');
(globalThis.__specimenFeatureImports ||= {}).zoom = 'loaded';

const SCALES = [
  { id: 'fit', label: '适合宽度' },
  { id: '0.5', label: '50%' },
  { id: '1', label: '100%' },
  { id: '2', label: '200%' },
  { id: '4', label: '400%' },
];

// pica v10 的默认导出是工厂函数，调用一次得到可复用的实例。
const pica = picaModule.default();

export function mount() {
  const controller = createPanel({
    feature: 'zoom',
    title: '放大查看',
    subtitle: `引擎：pica ${picaModule.Pica ? '（ESM 入口）' : '（CJS 入口）'}`,
    engineNote: '缩放由 pica 完成；原图与面板外壳来自共享模块。',
  });

  const toolbar = document.createElement('div');
  toolbar.className = 'zoom-toolbar';

  const label = document.createElement('label');
  label.textContent = '缩放倍率';
  label.htmlFor = 'zoom-scale';

  const select = document.createElement('select');
  select.id = 'zoom-scale';
  for (const scale of SCALES) {
    const option = document.createElement('option');
    option.value = scale.id;
    option.textContent = scale.label;
    if (scale.id === 'fit') option.selected = true;
    select.append(option);
  }

  const resetBtn = document.createElement('button');
  resetBtn.className = 'btn ghost';
  resetBtn.type = 'button';
  resetBtn.textContent = '居中';

  toolbar.append(label, select, resetBtn);

  const viewport = document.createElement('div');
  viewport.className = 'zoom-viewport';
  viewport.dataset.role = 'zoom-viewport';
  // 可聚焦并带描述，键盘用户打开后能落在这个可滚动区域上。
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', '缩放后的标本图，可滚动查看');

  const canvas = document.createElement('canvas');
  canvas.dataset.role = 'zoom-canvas';
  viewport.append(canvas);

  controller.body.prepend(toolbar, viewport);

  const state = {
    specimen: null,
    scale: 1,
    ready: false,
  };

  async function ensure() {
    if (state.specimen) return state.specimen;
    const specimen = await loadSpecimen();
    state.specimen = specimen;
    return specimen;
  }

  function targetWidth() {
    const { width } = state.specimen;
    if (select.value === 'fit') {
      const vw = viewport.clientWidth || 640;
      return Math.max(1, Math.min(width, Math.round(vw - 24)));
    }
    return Math.max(1, Math.round(width * Number(select.value)));
  }

  function resetScroll() {
    viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
    viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2;
  }

  async function render(reason) {
    const specimen = await ensure();
    const toWidth = targetWidth();
    const toHeight = Math.round((specimen.height / specimen.width) * toWidth);
    const started = performance.now();

    controller.setStatus('pica 正在缩放…', { busy: true });

    // pica v10 以“目标 canvas 自身的宽高”为输出尺寸，options 里的 toWidth 不再生效，
    // 必须先设置画布尺寸，再调用 resize。
    canvas.width = toWidth;
    canvas.height = toHeight;

    await pica.resize(specimen.bitmap, canvas, {
      filter: 'lanczos3',
    });

    state.scale = toWidth / specimen.width;
    state.ready = true;
    const elapsed = performance.now() - started;
    canvas.dataset.width = String(canvas.width);
    canvas.dataset.height = String(canvas.height);
    canvas.dataset.elapsed = elapsed.toFixed(1);
    viewport.dataset.ready = '1';
    resetScroll();

    controller.setStatus(
      `已渲染 <strong>${canvas.width} × ${canvas.height}</strong> · pica 用时 ${formatMs(elapsed)} · ${reason}`,
      { ready: true },
    );

    document.dispatchEvent(
      new CustomEvent('specimen:zoom-ready', {
        detail: { width: canvas.width, height: canvas.height, elapsed },
      }),
    );
  }

  let renderChain = Promise.resolve();
  select.addEventListener('change', () => {
    // 串行化多次缩放请求，避免同一块画布被并发写入。
    renderChain = renderChain
      .catch(() => {})
      .then(() => render(`倍率 ${select.selectedOptions[0]?.textContent}`));
  });
  resetBtn.addEventListener('click', (event) => {
    event.preventDefault();
    resetScroll();
  });

  controller.setStatus('正在按需加载标本与 pica…', { busy: true });
  render('首次打开').catch((error) => {
    console.error(error);
    controller.setStatus(`渲染失败：${error.message}`);
  });

  return {
    focus() {
      controller.focus();
      viewport.focus?.();
    },
    get ready() { return state.ready; },
    get canvas() { return canvas; },
    get scale() { return state.scale; },
  };
}
