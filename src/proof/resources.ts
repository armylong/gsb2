import type { ResourceId, ResourcePayload, ResourceTiming, Timeline } from './types';

/**
 * 模拟插件的两个必要外部依赖，全部走真实 HTTP 请求：
 *  - seal-engine：印章渲染引擎（二进制内核的 JSON 占位）
 *  - seal-assets：内置印章素材包
 *
 * 延迟由 vite 中间件读取 ?delay= 实现，因此 Chrome Network 面板里
 * 能看到真实的请求排队 / 下载时序，而不是 setTimeout 假象。
 */
const RESOURCE_PATHS: Record<ResourceId, string> = {
  'seal-engine': '/resources/seal-engine.json',
  'seal-assets': '/resources/seal-assets.json',
};

export class ResourceLoader {
  readonly timing: Record<ResourceId, ResourceTiming>;
  private cache = new Map<ResourceId, ResourcePayload>();

  constructor(
    private readonly timeline: Timeline,
    engineDelayMs: number,
    assetsDelayMs: number,
  ) {
    this.timing = {
      'seal-engine': { delayMs: engineDelayMs },
      'seal-assets': { delayMs: assetsDelayMs },
    };
  }

  async load(id: ResourceId): Promise<ResourcePayload> {
    const cached = this.cache.get(id);
    if (cached) return cached;

    const timing = this.timing[id];
    timing.startedAt = performance.now();
    this.timeline.emit('info', `资源请求发出：${id}（模拟延迟 ${timing.delayMs}ms）`);

    // 时间戳参数保证每次加载都是真实下载，禁用浏览器缓存
    const url = `${RESOURCE_PATHS[id]}?delay=${timing.delayMs}&t=${Date.now()}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`资源 ${id} 下载失败：HTTP ${res.status}`);
    const payload = (await res.json()) as ResourcePayload;

    timing.downloadedAt = performance.now();
    this.timeline.emit(
      'ok',
      `资源下载完成：${id}（请求起 ${(timing.downloadedAt - (timing.startedAt ?? timing.downloadedAt)).toFixed(0)}ms）`,
    );
    this.cache.set(id, payload);
    return payload;
  }

  get downloadedOrder(): ResourceId[] {
    return (Object.keys(this.timing) as ResourceId[])
      .filter((id) => this.timing[id].downloadedAt !== undefined)
      .sort(
        (a, b) =>
          (this.timing[a].downloadedAt ?? Number.POSITIVE_INFINITY) -
          (this.timing[b].downloadedAt ?? Number.POSITIVE_INFINITY),
      );
  }
}
