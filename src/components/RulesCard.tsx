export function RulesCard() {
  return (
    <div className="rules-card">
      <h3>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#9a6700" strokeWidth="2.2">
          <path d="M12 3l9 5-9 5-9-5 9-5z" />
          <path d="M3 13l9 5 9-5" />
        </svg>
        压线归属约定（本页固定规则）
      </h3>
      <ol>
        <li><b>R1 格内圆心</b>：按半开区间 <b>[左线, 右线)</b> 落格，每点归一格。</li>
        <li><b>R2 压公共竖线</b>：圆心恰好在线上 → 只归<b>竖线右侧</b>的格。</li>
        <li><b>R3 压公共横线</b>：→ 只归横线下侧的格。</li>
        <li><b>R4 压公共角</b>：两条线交点 → 只归<b>右下方</b>的格（不会四格重复计数）。</li>
        <li><b>R5 压网格外框</b>：落在最外圈线或「外框×内格线」交点 → 归<b>唯一相邻的内侧格</b>；外框四角归对应角格。</li>
        <li><b>R6 网格外</b>：圆心在行列覆盖之外 → 记「网格外」，不计任何格，但在逐点清单保留编号。</li>
      </ol>
      <div className="rule-callout">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" style={{ flex: 'none', marginTop: 1 }}>
          <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" />
        </svg>
        <span>
          样片一的 <b>P007</b> 同时压着<b>样片外框底边</b>与<b>网格底外框/竖格线交点</b>：按 R5+R2
          唯一归入 <b>C6·R7（第 6 列 · 第 7 行，格号 5,6）</b>，可在「逐点清单」搜 P007 定位。
          格子状态另有三分：勾除=<b>未观察</b>；格心在样片外框外=<b>超出范围</b>；其余为<b>已观察</b>（含 0 颗）。
        </span>
      </div>
    </div>
  );
}
