function l(a){return`
    <header class="topbar">
      <span class="brand">气象演示站 · 缓存交接 Demo</span>
      <nav>
        ${[{href:"./index.html",label:"风向故事",key:"wind"},{href:"../climate/index.html",label:"气候档案（同图例的另一条路径）",key:"climate"}].map(e=>`<a class="${e.key===a?"active":""}" href="${e.href}">${e.label}</a>`).join("")}
      </nav>
    </header>
    <main id="app"></main>
  `}function t(a){document.querySelector("#app").innerHTML=a}export{l,t as m};
