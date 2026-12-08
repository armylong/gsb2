export function stationGraph(data) {
  const { anchors, route } = data;
  const grid = [];
  for (let x = 60; x <= 1100; x += 80) {
    grid.push(`<line x1="${x}" y1="188" x2="${x}" y2="356" stroke="currentColor" stroke-opacity=".12" />`);
  }
  const routes = route.map((r) => {
    const start = anchors.find((a) => a.code === r.from);
    const end = anchors.find((a) => a.code === r.to);
    if (!start || !end) return '';  // ledger-scenario:station-guard
    const midY = Math.min(start.y, end.y) + 44;
    return `<path d="M ${start.x} ${start.y} C ${start.x + 70} ${midY}, ${end.x - 70} ${midY}, ${end.x} ${end.y}" fill="none" stroke="${r.color}" stroke-width="2" stroke-opacity=".85" />`;
  });
  const nodes = anchors.map((a) => {
    const fill = a.grade === '四类' ? '#8a5d00' : a.grade === '三类' ? '#eb6834' : '#2a78d6';
    return `<g><circle cx="${a.x}" cy="${a.y}" r="7" fill="${fill}" stroke="var(--panel)" stroke-width="2" /><text x="${a.x + 11}" y="${a.y + 3}" font-size="9.5" fill="currentColor" opacity=".72">${a.code}</text></g>`;
  }).join('');
  return `<svg viewBox="0 0 1160 392" role="img" aria-label="巡查路线与点位示意（非等比例）" style="width:100%;height:auto">
    <text x="60" y="26" font-size="11" fill="currentColor" opacity=".65">河谷主干线 · 点位按 K 里程编号</text>
    <text x="60" y="46" font-size="9" fill="currentColor" opacity=".45">蓝：一类 / 二类　橙：三类　棕：四级封闭</text>
    <g>${grid.join('')}</g>
    <path d="M60 188 H1100" stroke="currentColor" stroke-opacity=".22" />
    <path d="M60 356 H1100" stroke="currentColor" stroke-opacity=".16" />
    ${routes.join('')}
    ${nodes}
    <g font-size="9" fill="currentColor" opacity=".5"><text x="60" y="378">K0</text><text x="1078" y="378">K19+300</text></g>
  </svg>`;
}
