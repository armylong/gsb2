import { DEFAULT_LEFT_ARCHIVE, DEFAULT_RIGHT_ARCHIVE } from './config';

/** Hash 路由：静态托管任意目录下都可用，浏览器历史/前进后退由 hashchange 驱动。
 *  #/compare/<leftId>/<rightId>   双栏并排
 *  #/compare?left=..&right=..     等价查询形式
 *  #/doc/<archiveId>              单份档案直达
 */

export type Route =
  | { kind: 'compare'; left: string; right: string }
  | { kind: 'doc'; id: string }
  | { kind: 'unknown'; hash: string };

export function compareHash(left: string, right: string): string {
  return `#/compare/${encodeURIComponent(left)}/${encodeURIComponent(right)}`;
}

export function docHash(id: string): string {
  return `#/doc/${encodeURIComponent(id)}`;
}

export function defaultCompareHash(): string {
  return compareHash(DEFAULT_LEFT_ARCHIVE, DEFAULT_RIGHT_ARCHIVE);
}

export function parseHash(hash: string = window.location.hash): Route {
  const raw = hash.replace(/^#/, '');
  if (raw === '' || raw === '/' || raw === '/home' || raw === '/index.html') {
    return { kind: 'compare', left: DEFAULT_LEFT_ARCHIVE, right: DEFAULT_RIGHT_ARCHIVE };
  }

  const [pathPart, queryPart] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  const query = new URLSearchParams(queryPart ?? '');

  if (segments[0] === 'doc' && segments[1]) {
    return { kind: 'doc', id: segments[1] };
  }

  if (segments[0] === 'compare') {
    const left =
      segments[1] || query.get('left') || query.get('l') || DEFAULT_LEFT_ARCHIVE;
    const right =
      segments[2] || query.get('right') || query.get('r') || DEFAULT_RIGHT_ARCHIVE;
    return { kind: 'compare', left, right };
  }

  if (segments.length === 1 && segments[0] !== 'compare' && segments[0] !== 'doc') {
    // 允许 #/<archiveId> 作为单份直达的简写
    return { kind: 'doc', id: segments[0] };
  }

  return { kind: 'unknown', hash: raw };
}

export function subscribeRoute(handler: () => void): () => void {
  window.addEventListener('hashchange', handler);
  return () => window.removeEventListener('hashchange', handler);
}

/** 相对文档基址解析静态资源 URL（兼容子路径部署与 file 之外的静态服务器）。 */
export function assetUrl(relativePath: string): string {
  return new URL(relativePath, document.baseURI).href;
}
