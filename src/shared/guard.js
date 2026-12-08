export function assertAtlas(data, label) {
  if (!data || typeof data !== 'object') throw new Error(`${label}缺失：未取得图集对象`);
  if (!Array.isArray(data.anchors) || data.anchors.length === 0) throw new Error(`${label}异常：点位数组为空`);
  if (!Array.isArray(data.route) || data.route.length === 0) throw new Error(`${label}异常：巡查路线为空`);
  const broken = data.anchors.filter((item) => !item.code || !item.name);
  if (broken.length) throw new Error(`${label}异常：${broken.length} 个点位缺少编号或名称`);
  return data;
}
