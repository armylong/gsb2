function a(s){const{anchors:r,route:l}=s,n=[];for(let t=60;t<=1100;t+=80)n.push(`<line x1="${t}" y1="188" x2="${t}" y2="356" stroke="currentColor" stroke-opacity=".12" />`);const x=l.map(t=>{const o=r.find(i=>i.code===t.from),e=r.find(i=>i.code===t.to);if(!o||!e)return"";const c=Math.min(o.y,e.y)+44;return`<path d="M ${o.x} ${o.y} C ${o.x+70} ${c}, ${e.x-70} ${c}, ${e.x} ${e.y}" fill="none" stroke="${t.color}" stroke-width="2" stroke-opacity=".85" />`}),y=r.map(t=>{const o=t.grade==="四类"?"#8a5d00":t.grade==="三类"?"#eb6834":"#2a78d6";return`<g><circle cx="${t.x}" cy="${t.y}" r="7" fill="${o}" stroke="var(--panel)" stroke-width="2" /><text x="${t.x+11}" y="${t.y+3}" font-size="9.5" fill="currentColor" opacity=".72">${t.code}</text></g>`}).join("");return`<svg viewBox="0 0 1160 392" role="img" aria-label="巡查路线与点位示意（非等比例）" style="width:100%;height:auto">
    <text x="60" y="26" font-size="11" fill="currentColor" opacity=".65">河谷主干线 · 点位按 K 里程编号</text>
    <text x="60" y="46" font-size="9" fill="currentColor" opacity=".45">蓝：一类 / 二类　橙：三类　棕：四级封闭</text>
    <g>${n.join("")}</g>
    <path d="M60 188 H1100" stroke="currentColor" stroke-opacity=".22" />
    <path d="M60 356 H1100" stroke="currentColor" stroke-opacity=".16" />
    ${x.join("")}
    ${y}
    <g font-size="9" fill="currentColor" opacity=".5"><text x="60" y="378">K0</text><text x="1078" y="378">K19+300</text></g>
  </svg>`}export{a as stationGraph};
