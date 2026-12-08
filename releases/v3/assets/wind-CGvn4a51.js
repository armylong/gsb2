import"./wind-BES2lceR.js";import{l as b,m as E}from"./layout-Dna0e49s.js";import{l as g}from"./legend-DhYbAJUP.js";import{I as m}from"./intro-CVpNDmy7.js";const w="modulepreload",S=function(c,s){return new URL(c,s).href},v={},k=function(s,d,f){let h=Promise.resolve();if(d&&d.length>0){let o=function(e){return Promise.all(e.map(r=>Promise.resolve(r).then(l=>({status:"fulfilled",value:l}),l=>({status:"rejected",reason:l}))))};const t=document.getElementsByTagName("link"),i=document.querySelector("meta[property=csp-nonce]"),p=(i==null?void 0:i.nonce)||(i==null?void 0:i.getAttribute("nonce"));h=o(d.map(e=>{if(e=S(e,f),e in v)return;v[e]=!0;const r=e.endsWith(".css"),l=r?'[rel="stylesheet"]':"";if(!!f)for(let a=t.length-1;a>=0;a--){const u=t[a];if(u.href===e&&(!r||u.rel==="stylesheet"))return}else if(document.querySelector(`link[href="${e}"]${l}`))return;const n=document.createElement("link");if(n.rel=r?"stylesheet":w,r||(n.as="script"),n.crossOrigin="",n.href=e,p&&n.setAttribute("nonce",p),document.head.appendChild(n),r)return new Promise((a,u)=>{n.addEventListener("load",a),n.addEventListener("error",()=>u(new Error(`Unable to preload CSS for ${e}`)))})}))}function y(o){const t=new Event("vite:preloadError",{cancelable:!0});if(t.payload=o,window.dispatchEvent(t),!t.defaultPrevented)throw o}return h.then(o=>{for(const t of o||[])t.status==="rejected"&&y(t.reason);return s().catch(y)})};document.body.insertAdjacentHTML("afterbegin",b("wind"));E(`
  <section class="card" data-testid="intro">
    <h1>${m.heading}</h1>
    <p>${m.body}</p>
    <p class="tagline">${m.tagline}</p>
  </section>
  ${g()}
  <section class="card">
    <h2>风向动画（点击后才加载）</h2>
    <p class="hint">动画代码被拆成独立 chunk，只有用户点开时才会发起下载。</p>
    <button id="play-btn" type="button">▶ 播放风向动画</button>
    <div id="anim-slot"></div>
  </section>
`);document.querySelector("#play-btn").addEventListener("click",async()=>{const{renderWindAnimation:c}=await k(async()=>{const{renderWindAnimation:s}=await import("./animation-BNEhyEcc.js");return{renderWindAnimation:s}},[],import.meta.url);c(document.querySelector("#anim-slot")),document.querySelector("#play-btn").textContent="↻ 重播风向动画"});
