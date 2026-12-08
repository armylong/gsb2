// 两套构建共用的 chunk 分组规则。
//
// 目的：让“语言资源文件”在产物里可以被逐个数出来，而不是混进一个大 bundle。
// Vite 8 用 rolldown，output.manualChunks 不再生效，这里用 output.codeSplitting.groups。
//
// includeDependenciesRecursively 必须关掉：
// 否则某个语言分组会沿着 import 把共享的 helper / 日期核心模块一并吞进去，
// 产物里就会出现某个语言 chunk 被另一个语言入口静态依赖的怪现象。
const POSIX = (id) => id.split('\\').join('/');

export function dateLocaleName(id) {
  const normalized = POSIX(id);
  if (normalized.includes('/date-fns/locale/_lib/')) return null;
  const dir = normalized.match(/\/date-fns\/locale\/([^/]+)\/(?:_lib\/|index\.js$)/);
  if (dir) return `date-locale-${dir[1]}`;
  const entry = normalized.match(/\/date-fns\/locale\/([^/]+)\.js$/);
  if (entry && entry[1] !== 'index') return `date-locale-${entry[1]}`;
  return null;
}

export function packName(id) {
  const m = POSIX(id).match(/\/src\/packs\/([^/]+)\.js$/);
  return m ? `lang-pack-${m[1]}` : null;
}

function localeHelpers(id) {
  return POSIX(id).includes('/date-fns/locale/_lib/') ? 'date-locale-helpers' : null;
}

function dateCore(id) {
  const normalized = POSIX(id);
  return normalized.includes('/date-fns/') && !normalized.includes('/locale/') ? 'date-core' : null;
}

export const CHUNK_GROUPS = [
  { name: localeHelpers, debugName: 'date-locale-helpers' },
  { name: dateLocaleName, debugName: 'date-locale' },
  { name: packName, debugName: 'lang-pack' },
  { name: dateCore, debugName: 'date-core' },
].map((group) => ({ ...group, minSize: 0, includeDependenciesRecursively: false }));
