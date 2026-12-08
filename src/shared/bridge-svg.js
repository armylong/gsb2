export function bridgeSvg() {
  return `<svg class="guide-diagram" viewBox="0 0 300 140" role="img" aria-label="桥梁结构剖面示意：桥面、主梁、桥墩与支座">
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
  </svg>`;
}

export function supportSvg() {
  return `<svg class="guide-diagram" viewBox="0 0 300 120" role="img" aria-label="支座与墩身细部：垫石、支座、梁底间隙">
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
  </svg>`;
}
