// 标本原图加载器：放大与导出都走这一个入口。
// 页面上的 <img id="specimen-img"> 在冷开时已请求并显示同一张图；
// 这里直接用它构建 ImageBitmap，不再发起第二次网络请求（不 fetch、不重下）。
// 两个功能无论谁先开，都共享同一份 ImageBitmap（模块级缓存）。
import { bump } from './probe.js';

export const SPECIMEN_URL = '/specimen.png';
export const SPECIMEN_WIDTH = 1024;
export const SPECIMEN_HEIGHT = 768;

bump('shared:specimen');

let pending = null;

function imageElement() {
  const img = document.getElementById('specimen-img');
  if (!img) throw new Error('页面缺少 #specimen-img');
  if (img.complete && img.naturalWidth > 0) return Promise.resolve(img);
  return new Promise((resolve, reject) => {
    img.addEventListener('load', () => resolve(img), { once: true });
    img.addEventListener('error', () => reject(new Error('标本图解码失败')), { once: true });
  });
}

function transferredBytes() {
  // 用浏览器自己的资源计时读这张图的响应体大小，不额外发请求。
  const entries = performance.getEntriesByType('resource');
  const hit = entries.find((entry) => entry.name.includes(SPECIMEN_URL));
  return hit ? hit.encodedBodySize : null;
}

export function loadSpecimen() {
  if (!pending) {
    pending = (async () => {
      const img = await imageElement();
      const bitmap = await createImageBitmap(img);
      return {
        bitmap,
        width: bitmap.width,
        height: bitmap.height,
        bytes: transferredBytes(),
        source: 'page-img',
      };
    })();
  }
  return pending;
}
