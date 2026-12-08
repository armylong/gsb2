export function checkAtlas(atlas) {
  const seen = new Set();
  for (const item of atlas.anchors) {
    if (seen.has(item.code)) throw new Error(`点位编号重复：${item.code}`);
    seen.add(item.code);
    if (item.grade === '四类' && !item.focus) throw new Error(`四级点位缺少复检重点：${item.code}`);
  }
  for (const route of atlas.route) {
    const hasStart = atlas.anchors.some((a) => a.code === route.from);
    const hasEnd = atlas.anchors.some((a) => a.code === route.to);
    if (!hasStart || !hasEnd) throw new Error(`路线端点缺失：${route.code}`);
  }
  return { points: atlas.anchors.length, routes: atlas.route.length, ok: true };
}
