function s(a){a.innerHTML=`
    <div class="wind-stage" role="img" aria-label="风向循环动画">
      <span class="arrow a1">➤</span>
      <span class="arrow a2">➤</span>
      <span class="arrow a3">➤</span>
      <span class="arrow a4">➤</span>
    </div>
    <p class="hint">动画 chunk 已执行：西北风 → 北风 → 东北风 → 东风 循环。</p>
  `}export{s as renderWindAnimation};
