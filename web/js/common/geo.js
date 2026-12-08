// 分区元数据加载与命中计算。zones.json 很小（约 3KB），首屏随总览图一起加载，
// 用于点击分区看说明；重量级的 tiles-manifest 与图块在进入细节后才加载。

export async function loadZones(url = "assets/zones.json") {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`zones.json HTTP ${res.status}`);
  return res.json();
}

export function zoneAt(zones, wx, wy) {
  for (const z of zones) {
    if (wx >= z.x0 && wx <= z.x1 && wy >= z.y0 && wy <= z.y1) return z;
  }
  return null;
}

export function zoneCenter(z) {
  return { x: (z.x0 + z.x1) / 2, y: (z.y0 + z.y1) / 2 };
}
