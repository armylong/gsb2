export function Guide() {
  return (
    <div className="card guide">
      <details>
        <summary>演练指南（建议先打开两个标签页再展开）</summary>
        <ol>
          <li>
            <strong>打开双窗口：</strong>在第一个窗口点 <span className="kbd">在新标签页打开同一份</span>，两个窗口显示为
            <em> 窗口 A / 窗口 B</em>。先打开的一方会先拿到执笔权，另一方只能阅读已保存版本。
          </li>
          <li>
            <strong>申请交接（不抢锁）：</strong>等候方点 <span className="kbd">申请交接</span>，执笔方会看到申请但位置不变；执笔方可以选择
            <span className="kbd">确认保存并交接</span> 或 <span className="kbd">保留草稿并交接</span>。接手方会显示“从 v? 版本开始写”，原窗口仍保留未确认文字。
          </li>
          <li>
            <strong>模拟崩溃：</strong>执笔方点 <span className="kbd">模拟窗口突然关闭</span>，心跳停止；等待方等到租约倒计时归零后点
            <span className="kbd">租约到期，接手</span>。原窗口点 <span className="kbd">恢复连接</span> 后会看到已被接手，并可把自己的草稿
            <span className="kbd">另存为练习副本</span>。
          </li>
          <li>
            <strong>同时接手演练：</strong>两个窗口都打开同一提纲，任一方点 <span className="kbd">发起同时接手</span>，
            1.5 秒后两边自动抢锁，<strong>只有一方获胜</strong>。两边都改字并分别做正式保存/延迟旧保存，最终只有基于最新版本的保存进入正式提纲，
            被拒的一方只在自己窗口看到冲突说明。
          </li>
          <li>
            <strong>不相关提纲：</strong>顶部切换到另一份提纲，锁与交接按提纲各自独立，互不影响。
            <span className="kbd">从头重置演练</span> 会清掉所有本地数据并刷新。
          </li>
        </ol>
      </details>
    </div>
  );
}
