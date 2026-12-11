import type { ArchiveIndex, ArchiveManifest } from '../types';
import { assetUrl } from '../router';

/** 档案仓库：索引与清单（含全部正文）随档案打开获取；
 *  清单里只有表格尺寸/规模元数据，不含高精度图片字节。 */

let indexPromise: Promise<ArchiveIndex> | null = null;
const manifestCache = new Map<string, ArchiveManifest>();

export function loadArchiveIndex(): Promise<ArchiveIndex> {
  if (!indexPromise) {
    indexPromise = fetchJson<ArchiveIndex>(assetUrl('archives/index.json'));
  }
  return indexPromise;
}

export async function loadManifest(archiveId: string): Promise<ArchiveManifest> {
  const cached = manifestCache.get(archiveId);
  if (cached) return cached;

  const index = await loadArchiveIndex();
  const entry = index.archives.find((a) => a.id === archiveId);
  if (!entry) {
    throw new Error(`档案库中不存在编号为「${archiveId}」的档案`);
  }
  const manifest = await fetchJson<ArchiveManifest>(assetUrl(entry.manifest));
  if (manifest.id !== archiveId) {
    throw new Error(`档案清单 id 不一致：期望 ${archiveId}，实际 ${manifest.id}`);
  }
  manifestCache.set(archiveId, manifest);
  return manifest;
}

export function tableImageUrl(manifest: ArchiveManifest, tableSrc: string): string {
  // tableSrc 形如 tables/cnc-t1.png，相对于该档案目录 archives/<id>/
  return assetUrl(`archives/${manifest.id}/${tableSrc}`);
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`档案数据读取失败：${url}（HTTP ${response.status}）`);
  }
  return (await response.json()) as T;
}
