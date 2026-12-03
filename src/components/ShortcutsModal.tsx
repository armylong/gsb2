import { useEffect, useRef } from 'react';
import { store, useAppState } from '../store';
import { closePalette, openPalette } from '../palette';
import { quickRun } from '../quick';

/** 快捷键与验收说明弹窗（由「查看键盘快捷键」命令或头部 ? 按钮打开）。 */
export function ShortcutsModal() {
  const helpOpen = useAppState().helpOpen;
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!helpOpen) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        store.set({ helpOpen: false });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [helpOpen]);

  if (!helpOpen) return null;

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) store.set({ helpOpen: false });
      }}
      role="presentation"
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-label="快捷键与演示说明">
        <div className="modal-head">
          <h2>⌨️ 命令面板使用指南</h2>
          <button ref={closeRef} type="button" className="icon-btn" aria-label="关闭" onClick={() => store.set({ helpOpen: false })}>
            ×
          </button>
        </div>

        <div className="modal-body">
          <section>
            <h3>键盘操作</h3>
            <ul className="key-table">
              <li><span><kbd>⌘</kbd> + <kbd>K</kbd> / <kbd>Ctrl</kbd> + <kbd>K</kbd></span><span>在任意页面打开 / 关闭面板（两个示例页与所有文档页共用）</span></li>
              <li><span><kbd>↑</kbd> <kbd>↓</kbd></span><span>在结果间移动高亮，新结果到达时尽量停在同一条</span></li>
              <li><span><kbd>↵</kbd> Enter</span><span>执行高亮命令；不可用命令会当场提示原因</span></li>
              <li><span><kbd>Esc</kbd></span><span>输入有内容时先清空输入（露出最近执行），再按一次关闭并回到原控件</span></li>
              <li><span>鼠标</span><span>点击任意结果直接执行；点击遮罩关闭</span></li>
            </ul>
          </section>

          <section>
            <h3>搜索与出处</h3>
            <p>可以只输一两个字、多词组合或命令别称（如 <code>dark</code>、<code>palette</code>、<code>值班</code>、<code>race-slow</code>）。命中的字段会高亮，并标注「名称 / 别称 / 关键词 / 描述 / 出处」。同名命令会带明确来源徽标，例如两条都叫<strong>「导出手册」</strong>：</p>
            <ul className="demo-list">
              <li><span className="badge badge-common">本站常用</span> 本站动作是调起打印 / 另存 PDF；</li>
              <li><span className="badge badge-dir">目录 · 匠造社区目录</span> 目录动作是创建社区导出任务 DIR-2048。</li>
            </ul>
          </section>

          <section>
            <h3>内置演示样例</h3>
            <ul className="demo-list">
              <li><button type="button" className="link-btn" onClick={() => { store.set({ helpOpen: false }); openPalette('导出手册'); }}>搜索「导出手册」</button> —— 看同名不同源、动作不同的一对命令。</li>
              <li><button type="button" className="link-btn" onClick={() => { store.set({ helpOpen: false }); void quickRun({ type: 'race-demo' }, '竞态演示'); }}>运行竞态演示</button> —— 慢查询 2.6s 先发，0.7s 后改发「设备」，慢响应迟到被轮次守卫丢弃；面板打开后底部「时序日志」可见全过程。</li>
              <li><button type="button" className="link-btn" onClick={() => { store.set({ helpOpen: false }); openPalette('失败'); }}>搜索「失败」</button> —— 触发目录内置失败样例，目录组出现错误与「重试目录」，本站命令照常可用。</li>
              <li>在面板执行「模拟目录服务故障 / 恢复」可切换全局故障开关，再点「重试目录」只重跑目录组。</li>
            </ul>
          </section>

          <section>
            <h3>最近执行</h3>
            <p>清空输入后顶部就是「最近执行」（最多 8 条，本地持久化）。换页后记录仍显示原属页面与回执；若某条是原页面专属命令而你已离开，它会标记「当前页不可用」，回车只会给出提示、不会执行。</p>
          </section>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn btn-primary" onClick={() => { store.set({ helpOpen: false }); closePalette(); openPalette(); }}>
            打开命令面板 <kbd>⌘K</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
