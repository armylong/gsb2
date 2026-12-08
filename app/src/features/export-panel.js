// 导出功能：动态 import 后才执行。
// 依赖：pica（缩小到选定长边） + UPNG（PNG 编码） + 共享模块。
// 注意这里用 `pica` 的另一个入口写法；before/after 两套构建的区别正来自此。
import { createPanel } from '../shared/panel.js';
import { loadSpecimen } from '../shared/specimen.js';
import { bump } from '../shared/probe.js';
import { formatBytes, formatMs, makeDownloadLink } from '../shared/format.js';
import * as picaModule from '#pica-export';
import { recordPicaModule } from '../shared/pica-registry.js';
import UPNG from 'upng-js';

recordPicaModule('export', picaModule);

bump('feature:export');
(globalThis.__specimenFeatureImports ||= {}).export = 'loaded';

const LONG_EDGES = [
  { value: 2048, label: '2048 px' },
  { value: 1536, label: '1536 px' },
  { value: 1024, label: '1024 px（原尺寸）' },
  { value: 768, label: '768 px' },
];

// pica v10 的默认导出是工厂函数；两个功能各自实例化，但库代码是否共用由模块对象比较得出。
const pica = picaModule.default();

export function mount() {
  const controller = createPanel({
    feature: 'export',
    title: '导出图片',
    subtitle: '引擎：pica + UPNG',
    engineNote: 'pica 负责重采样，UPNG 负责编码 PNG；两者都只在打开本功能时加载。',
  });

  const controls = document.createElement('div');
  controls.className = 'export-controls';

  const longEdgeField = document.createElement('label');
  longEdgeField.className = 'field';
  longEdgeField.htmlFor = 'export-long-edge';
  const longEdgeLabel = document.createElement('span');
  longEdgeLabel.textContent = '输出长边';
  const longEdgeSelect = document.createElement('select');
  longEdgeSelect.id = 'export-long-edge';
  longEdgeSelect.dataset.role = 'export-long-edge';
  for (const option of LONG_EDGES) {
    const el = document.createElement('option');
    el.value = String(option.value);
    el.textContent = option.label;
    if (option.value === 1024) el.selected = true;
    longEdgeSelect.append(el);
  }
  longEdgeField.append(longEdgeLabel, longEdgeSelect);

  const qualityField = document.createElement('label');
  qualityField.className = 'field';
  qualityField.htmlFor = 'export-format';
  const qualityLabel = document.createElement('span');
  qualityLabel.textContent = '编码';
  const formatSelect = document.createElement('select');
  formatSelect.id = 'export-format';
  formatSelect.dataset.role = 'export-format';
  for (const option of [
    { value: 'png', label: 'PNG（无损，UPNG）' },
    { value: 'jpeg', label: 'JPEG（浏览器 canvas）' },
  ]) {
    const el = document.createElement('option');
    el.value = option.value;
    el.textContent = option.label;
    formatSelect.append(el);
  }
  qualityField.append(qualityLabel, formatSelect);

  const runBtn = document.createElement('button');
  runBtn.className = 'btn primary';
  runBtn.type = 'button';
  runBtn.dataset.role = 'export-run';
  runBtn.textContent = '生成可下载图片';

  controls.append(longEdgeField, qualityField, runBtn);
  controller.body.prepend(controls);

  const preview = document.createElement('div');
  preview.className = 'export-preview';
  preview.dataset.role = 'export-preview';
  const placeholder = document.createElement('span');
  placeholder.className = 'placeholder';
  placeholder.textContent = '选择尺寸与编码后，点「生成可下载图片」。';
  preview.append(placeholder);
  controller.body.append(preview);

  const actions = document.createElement('div');
  actions.className = 'export-actions';
  controller.body.append(actions);

  const state = { specimen: null, working: false, last: null, objectUrl: null };

  async function ensure() {
    if (state.specimen) return state.specimen;
    state.specimen = await loadSpecimen();
    return state.specimen;
  }

  function targetSize(specimen) {
    const longEdge = Number(longEdgeSelect.value);
    const isLandscape = specimen.width >= specimen.height;
    const scale = longEdge / (isLandscape ? specimen.width : specimen.height);
    return {
      width: Math.max(1, Math.round(specimen.width * scale)),
      height: Math.max(1, Math.round(specimen.height * scale)),
      longEdge,
      scale,
    };
  }

  async function produce() {
    if (state.working) return null;
    state.working = true;
    runBtn.disabled = true;
    controller.setStatus('正在准备画布…', { busy: true });
    const started = performance.now();

    try {
      const specimen = await ensure();
      const target = targetSize(specimen);
      const sampleCanvas = document.createElement('canvas');

      let bytes;
      let mime;
      let filename;
      let engine;

      if (formatSelect.value === 'png' && target.width === specimen.width) {
        // 不需要重采样：直接使用共享的原图字节，经 UPNG 重新压缩（演示用）。
        controller.setStatus('无需缩放，直接编码…', { busy: true });
        const data = new ImageData(specimen.width, specimen.height);
        drawToData(specimen, data);
        bytes = UPNG.encode([data.data.buffer], specimen.width, specimen.height, 0);
        mime = 'image/png';
        filename = `specimen-${target.longEdge}px.png`;
        engine = 'UPNG 直编';
      } else {
        // 需要缩放：pica 以目标 canvas 的宽高为输出尺寸，先设尺寸再重采样。
        sampleCanvas.width = target.width;
        sampleCanvas.height = target.height;
        await pica.resize(specimen.bitmap, sampleCanvas, {
          filter: 'lanczos3',
        });

        if (target.width !== sampleCanvas.width) {
          throw new Error('pica 输出尺寸与请求不一致');
        }

        if (formatSelect.value === 'png') {
          const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
          const data = ctx.getImageData(0, 0, sampleCanvas.width, sampleCanvas.height);
          bytes = UPNG.encode([data.data.buffer], sampleCanvas.width, sampleCanvas.height, 0);
          mime = 'image/png';
          filename = `specimen-${target.longEdge}px.png`;
          engine = 'pica + UPNG';
        } else {
          const blob = await new Promise((resolve, reject) => {
            sampleCanvas.toBlob(
              (value) => (value ? resolve(value) : reject(new Error('toBlob 返回空'))),
              'image/jpeg',
              0.9,
            );
          });
          bytes = blob;
          mime = 'image/jpeg';
          filename = `specimen-${target.longEdge}px.jpg`;
          engine = 'pica + canvas';
        }
      }

      const blob =
        bytes instanceof Blob ? bytes : new Blob([bytes], { type: mime });
      const elapsed = performance.now() - started;

      const { link, url } = makeDownloadLink(blob, filename);
      // 重新生成时释放上一轮的对象 URL，避免长期占用内存。
      if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = url;
      actions.replaceChildren(link);

      const img = document.createElement('img');
      img.src = url;
      img.alt = `导出预览 ${target.width} × ${target.height}`;
      img.dataset.width = String(target.width);
      img.dataset.height = String(target.height);
      await img.decode().catch(() => {});
      preview.replaceChildren(img);
      preview.dataset.ready = '1';

      state.last = {
        width: target.width,
        height: target.height,
        bytes: blob.size,
        mime,
        engine,
        elapsed,
        filename,
      };

      controller.setStatus(
        `已生成 <strong>${target.width} × ${target.height}</strong> · ${formatBytes(blob.size)} · ${engine} · ${formatMs(elapsed)}`,
        { ready: true },
      );

      document.dispatchEvent(
        new CustomEvent('specimen:export-ready', {
          detail: { width: target.width, height: target.height, bytes: blob.size, mime, elapsed },
        }),
      );

      return { blob, url, filename, ...state.last };
    } catch (error) {
      console.error(error);
      controller.setStatus(`导出失败：${error.message}`);
      document.dispatchEvent(
        new CustomEvent('specimen:export-error', { detail: { message: error.message } }),
      );
      throw error;
    } finally {
      state.working = false;
      runBtn.disabled = false;
    }
  }

  runBtn.addEventListener('click', (event) => {
    event.preventDefault();
    produce().catch(() => {});
  });

  controller.setStatus('正在按需加载 UPNG 与 pica…', { busy: true });
  // 加载完成不等于自动导出：等待用户点按钮。
  ensure()
    .then((specimen) => {
      controller.setStatus(`原图已就绪（${specimen.width} × ${specimen.height}），点按钮生成导出图。`, {
        ready: true,
      });
    })
    .catch((error) => controller.setStatus(`原图加载失败：${error.message}`));

  return {
    focus() {
      controller.focus();
      runBtn.focus({ preventScroll: true });
    },
    produce,
    get last() { return state.last; },
  };
}

function drawToData(specimen, imageData) {
  const canvas = new OffscreenCanvas(specimen.width, specimen.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(specimen.bitmap, 0, 0);
  const copy = ctx.getImageData(0, 0, specimen.width, specimen.height);
  imageData.data.set(copy.data);
}
