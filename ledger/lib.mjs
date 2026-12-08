export function fmtBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(2)} MB`;
}

export function fmtPct(part, total) {
  if (!total) return '0%';
  const pct = (part / total) * 100;
  if (pct > 0 && pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

export function fmtInt(n) {
  return new Intl.NumberFormat('zh-CN').format(n);
}

export function shortHash(hash, n = 8) {
  return hash ? hash.slice(0, n) : '—';
}

export function fileLabel(file) {
  if (!file) return '—';
  return file.split('/').pop();
}

export function chunkKind(chunk) {
  if (chunk.isEntry) return 'entry';
  if (chunk.facadeModuleId && !chunk.facadeModuleId.startsWith('src/')) return 'css';
  if (chunk.facadeModuleId) return 'async';
  return 'shared';
}

export function chunkKindLabel(kind) {
  return {
    entry: '入口包',
    shared: '静态共用包',
    async: '按需包',
    css: '样式包',
    'entry-css': '入口样式',
  }[kind] || kind;
}
