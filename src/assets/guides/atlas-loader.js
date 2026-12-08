import { assertAtlas } from '../../shared/guard.js';

export async function loadAtlas() {
  const data = (await import('./atlas-table.js')).getAtlas();
  const atlas = assertAtlas(data, '巡检图解数据');
  // ledger-scenario:verify-begin
  const { checkAtlas } = await import('./atlas-verify.js');
  atlas.verification = checkAtlas(atlas);
  // ledger-scenario:verify-end
  return atlas;
}

export async function loadGraph(data) {
  const { stationGraph } = await import('./station-graph.js');
  return stationGraph(data);
}
