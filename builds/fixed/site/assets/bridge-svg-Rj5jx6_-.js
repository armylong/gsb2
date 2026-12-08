const p="modulepreload",m=function(h,l){return new URL(h,l).href},g={},k=function(l,d,u){let x=Promise.resolve();if(d&&d.length>0){let n=function(t){return Promise.all(t.map(o=>Promise.resolve(o).then(s=>({status:"fulfilled",value:s}),s=>({status:"rejected",reason:s}))))};const e=document.getElementsByTagName("link"),i=document.querySelector("meta[property=csp-nonce]"),f=(i==null?void 0:i.nonce)||(i==null?void 0:i.getAttribute("nonce"));x=n(d.map(t=>{if(t=m(t,u),t in g)return;g[t]=!0;const o=t.endsWith(".css"),s=o?'[rel="stylesheet"]':"";if(!!u)for(let a=e.length-1;a>=0;a--){const c=e[a];if(c.href===t&&(!o||c.rel==="stylesheet"))return}else if(document.querySelector(`link[href="${t}"]${s}`))return;const r=document.createElement("link");if(r.rel=o?"stylesheet":p,o||(r.as="script"),r.crossOrigin="",r.href=t,f&&r.setAttribute("nonce",f),document.head.appendChild(r),o)return new Promise((a,c)=>{r.addEventListener("load",a),r.addEventListener("error",()=>c(new Error(`Unable to preload CSS for ${t}`)))})}))}function y(n){const e=new Event("vite:preloadError",{cancelable:!0});if(e.payload=n,window.dispatchEvent(e),!e.defaultPrevented)throw n}return x.then(n=>{for(const e of n||[])e.status==="rejected"&&y(e.reason);return l().catch(y)})};function w(){return`<svg class="guide-diagram" viewBox="0 0 300 140" role="img" aria-label="桥梁结构剖面示意：桥面、主梁、桥墩与支座">
    <g fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">
      <path d="M12 44 H288" />
      <path d="M12 52 H288" stroke-dasharray="6 5" opacity=".45" />
      <path d="M44 52 V112 M256 52 V112" />
      <path d="M44 112 H256" opacity=".35" />
      <path d="M44 52 H256" opacity=".25" />
      <path d="M70 44 L96 30 L122 44 M178 44 L204 30 L230 44" stroke-dasharray="4 4" opacity=".6" />
      <circle cx="44" cy="56" r="4" /><circle cx="256" cy="56" r="4" />
    </g>
    <g font-size="9" fill="currentColor" opacity=".8">
      <text x="14" y="24">桥面系</text>
      <text x="118" y="72">主梁</text>
      <text x="42" y="128">桥墩</text>
      <text x="238" y="128">桥墩</text>
      <text x="236" y="50" opacity=".9">支座</text>
    </g>
  </svg>`}function M(){return`<svg class="guide-diagram" viewBox="0 0 300 120" role="img" aria-label="支座与墩身细部：垫石、支座、梁底间隙">
    <g fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">
      <rect x="46" y="24" width="208" height="18" rx="3" />
      <rect x="72" y="42" width="156" height="8" rx="2" opacity=".6" />
      <rect x="96" y="52" width="108" height="14" rx="3" />
      <path d="M88 40 h8 M88 66 h8" opacity=".5" />
      <path d="M120 84 V108 M180 84 V108" stroke-dasharray="7 5" opacity=".55" />
      <path d="M96 84 H204" opacity=".35" />
      <path d="M150 66 V84" stroke-dasharray="3 3" opacity=".5" />
    </g>
    <g font-size="9" fill="currentColor" opacity=".8">
      <text x="252" y="37">梁体</text>
      <text x="252" y="63">支座</text>
      <text x="252" y="98">墩身</text>
      <text x="154" y="80">间隙</text>
    </g>
  </svg>`}export{k as _,w as b,M as s};
