import * as THREE from 'three';
import type { SlabConfig } from './physics';
import type { SlabRuntime } from './slabs';

/**
 * 截图：同一相机视角下保存
 *  1) 正常厚度图；
 *  2) 厚度对照图（所有样板厚度 × factor，默认 2）。
 * 加厚只影响几何，颜色/吸收系数不变，对照图可直接观察路径加长后的变暗。
 */
export function capturePair(opts: {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  postScene: THREE.Scene;
  postCamera: THREE.OrthographicCamera;
  renderTarget: THREE.WebGLRenderTarget;
  camera: THREE.PerspectiveCamera;
  slabs: SlabConfig[];
  runtimes: Map<string, SlabRuntime>;
  factor?: number;
}): { normal: string; thick: string } {
  const {
    renderer,
    scene,
    postScene,
    postCamera,
    renderTarget,
    camera,
    slabs,
    runtimes,
  } = opts;
  const factor = opts.factor ?? 2;

  const renderOnce = (): string => {
    // 与主循环同一管线：先渲染到线性离屏缓冲，再做 sRGB 后处理上屏
    renderer.setRenderTarget(renderTarget);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(postScene, postCamera);
    return renderer.domElement.toDataURL('image/png');
  };

  const normal = renderOnce();

  const saved = slabs.map((s) => s.thickness);
  for (const s of slabs) {
    s.thickness *= factor;
    runtimes.get(s.id)?.rebuildGeometry();
  }
  const thick = renderOnce();
  slabs.forEach((s, i) => {
    s.thickness = saved[i];
    runtimes.get(s.id)?.rebuildGeometry();
  });

  return { normal, thick };
}

function download(dataUrl: string, filename: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function savePair(pair: { normal: string; thick: string }, tag: string): void {
  const stamp = new Date()
    .toISOString()
    .replace(/[:T]/g, '-')
    .slice(0, 19);
  download(pair.normal, `${tag}-normal-${stamp}.png`);
  download(pair.thick, `${tag}-thickness-x2-${stamp}.png`);
}
