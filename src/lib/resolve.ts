import type {
  Audience,
  ResolvedSpeech,
  Route,
  RouteOverride,
  Settings,
  Stop,
} from '../types';

const isBlank = (s?: { text: string } | null): s is { text: string; updatedAt: number } =>
  !!s && s.text.trim().length > 0;

/**
 * 解析某条线路（route 为 null 表示只看公共层）上、
 * 某个停靠点、某个受众版本实际会显示的讲词。
 *
 * 回退规则：
 * 1. 线路独有版本 → 公共版本
 * 2. 儿童版缺失 → 按 settings.childFallback 回退普通版或显式标缺失
 */
export function resolveSpeech(
  stop: Stop,
  route: Route | null,
  audience: Audience,
  settings: Settings,
): ResolvedSpeech {
  const override: RouteOverride | undefined = route?.overrides.find(
    (o) => o.stopId === stop.id,
  );

  // 第一步：在指定受众下，先找线路独有，再找公共
  const routeVersion =
    audience === 'child' ? override?.speech.child : override?.speech.normal;
  const publicVersion =
    audience === 'child' ? stop.speech.child : stop.speech.normal;

  if (isBlank(routeVersion)) {
    return {
      requested: audience,
      audience,
      text: routeVersion.text,
      source: 'route',
      fellBack: false,
      updatedAt: routeVersion.updatedAt,
    };
  }
  if (isBlank(publicVersion)) {
    return {
      requested: audience,
      audience,
      text: publicVersion.text,
      source: 'public',
      fellBack: false,
      updatedAt: publicVersion.updatedAt,
    };
  }

  // 第二步：指定受众完全没有内容
  if (audience === 'child') {
    if (settings.childFallback === 'mark-missing') {
      return {
        requested: audience,
        audience: null,
        text: '',
        source: 'missing',
        fellBack: true,
        updatedAt: null,
      };
    }
    // 回退普通版：线路层优先，再公共层
    const routeNormal = override?.speech.normal;
    const publicNormal = stop.speech.normal;
    if (isBlank(routeNormal)) {
      return {
        requested: audience,
        audience: 'normal',
        text: routeNormal.text,
        source: 'route',
        fellBack: true,
        updatedAt: routeNormal.updatedAt,
      };
    }
    if (isBlank(publicNormal)) {
      return {
        requested: audience,
        audience: 'normal',
        text: publicNormal.text,
        source: 'public',
        fellBack: true,
        updatedAt: publicNormal.updatedAt,
      };
    }
  }

  return {
    requested: audience,
    audience: null,
    text: '',
    source: 'missing',
    fellBack: false,
    updatedAt: null,
  };
}

/** 来源徽标文案 */
export function sourceBadge(r: ResolvedSpeech): { label: string; tone: 'route' | 'public' | 'missing' } {
  if (r.source === 'missing') {
    return { label: '无可用讲词', tone: 'missing' };
  }
  const layer = r.source === 'route' ? '线路独有' : '公共讲词';
  const audience = r.audience === 'child' ? '儿童版' : '普通版';
  const fallback = r.fellBack ? '（儿童版缺失，已回退普通版）' : '';
  return { label: `${layer} · ${audience}${fallback}`, tone: r.source };
}

/** 找出停靠点（按编号）出现在哪些线路里（公共点可在两条线上看） */
export function routesContainingCode(routes: Route[], code: string): Route[] {
  return routes.filter((r) => r.stopCodes.includes(code));
}
