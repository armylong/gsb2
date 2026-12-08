// 乙版等深线计算 Worker：重活（采样 + 等值线提取 + 底色渲染）全部在这里，
// 主线程永远不会被这 25 万点级的计算堵住。
import { GRID } from '../shared/field.js';
import { sampleGrid, contourSegments, depthImage } from '../shared/marching.js';

self.onmessage = async (e) => {
  const { seq, t, threshold } = e.data;
  const g = sampleGrid(GRID.nx, GRID.ny, t);
  const segs = contourSegments(g, GRID.nx, GRID.ny, threshold);
  const bmp = await createImageBitmap(depthImage(g, GRID.nx, GRID.ny));
  self.postMessage({ seq, t, threshold, segs, bmp }, [segs.buffer, bmp]);
};
