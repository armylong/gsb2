import { bump } from './probe.js';

bump('shared:format');

const UNITS = ['B', 'KB', 'MB', 'GB'];

export function formatBytes(bytes) {
  let value = Number(bytes) || 0;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value < 10 ? 1 : 0;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

export function formatMs(ms) {
  return ms < 1 ? '<1 ms' : `${Math.round(ms)} ms`;
}

export function suggestFilename({ longEdge, scale }) {
  if (scale && scale !== 1) return `specimen-${Math.round(scale * 100)}pct.png`;
  return `specimen-${longEdge}px.png`;
}

export function makeDownloadLink(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.className = 'download-link';
  link.href = url;
  link.download = filename;
  link.dataset.role = 'download';
  link.textContent = `下载 ${filename}（${formatBytes(blob.size)}）`;
  return { link, url };
}
