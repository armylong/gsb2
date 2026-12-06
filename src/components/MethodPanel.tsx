export function MethodPanel() {
  return (
    <div className="panel method-panel">
      <div className="panel-head">
        <h2>简化口径</h2>
        <span className="panel-sub">只够解释走向，不是建筑模拟</span>
      </div>
      <div className="method-eq">
        <span className="eq-main">q = 通流系数 ×（p<sub>前</sub> − p<sub>后</sub> + 风头）</span>
        <span className="eq-sub">通流系数 = 类型系数（窗 1.15 / 门 2.2）× 开度（1%–100% 线性）</span>
      </div>
      <ul className="method-list">
        <li>
          <strong>节点</strong>：每间房、走廊、三个外侧点各有一个静压。外侧压力由你给定，室内压力由
          「每间房送入总量 = 排出总量」的线性方程组解出。
        </li>
        <li>
          <strong>连线</strong>：每扇窗/门看作一根管道，箭头方向与线宽表示相对流向和流量；关闭的开口断流。
        </li>
        <li>
          <strong>风机</strong>：只装在窗上，固定 ±18 Pa 风头，正向为向室内送、反向为向室外排；可与压差叠加。
        </li>
        <li>
          <strong>安静阈值</strong>：|q| 小于 0.5 视为“没有可确认净流”，画面以安静状态表示（≈），不画箭头。
        </li>
        <li>
          <strong>两组特殊情况</strong>：房间所有开口关闭 → 全出入口封闭；一组房间与三个外侧点都不连通 →
          与外侧断开，组内不给出净流向。两股相反气流进出相等时标为“进出抵消”。
        </li>
        <li>不模拟温度、密度、高度、湍流与真实建筑几何；数值只用于同页内相对比较。</li>
      </ul>
    </div>
  )
}
