const s=[{cls:"l1",label:"无风 / 软风（0–1 级）"},{cls:"l2",label:"轻风（2–3 级）"},{cls:"l3",label:"和风（4–5 级）"},{cls:"l4",label:"强风（6 级以上）"},{cls:"l5",label:"烈风（8 级以上）· v3 新增"}];function e(){return`
    <section class="card" data-testid="legend">
      <h2>常用图例：风力等级</h2>
      <ul class="legend">
        ${s.map(l=>`<li><span class="dot ${l.cls}"></span>${l.label}</li>`).join("")}
      </ul>
    </section>
  `}export{e as l};
