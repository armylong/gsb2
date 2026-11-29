import { useStore, exportState } from '../store';
import { validateAllRoutes } from '../lib/validate';
import { Badge } from './Badge';

interface ToolbarProps {
  onOpen: (kind: 'settings' | 'import' | 'history') => void;
}

export function Toolbar({ onOpen }: ToolbarProps) {
  const { state, dispatch } = useStore();
  const issues = validateAllRoutes(state.routes, state.stops);
  const overrideCount = state.routes.reduce((n, r) => n + r.overrides.length, 0);

  return (
    <header className="app-header">
      <div className="app-header__top">
        <div>
          <h1>博物馆导览文本校对台</h1>
          <p className="muted">
            草稿自动保存在本机浏览器 ·
            <Badge tone="neutral">{state.stops.length} 个停靠点</Badge>
            <Badge tone="neutral">{state.routes.length} 条线路</Badge>
            <Badge tone="route">{overrideCount} 处线路独有版本</Badge>
            {issues.length > 0 && <Badge tone="danger">{issues.length} 个顺序问题</Badge>}
          </p>
        </div>
        <div className="toolbar-actions">
          <button className="btn" onClick={() => exportState(state)}>
            导出草稿
          </button>
          <button className="btn" onClick={() => onOpen('import')}>
            导入草稿
          </button>
          <button className="btn btn--ghost" onClick={() => onOpen('history')}>
            修改记录
          </button>
          <button className="btn btn--ghost" onClick={() => onOpen('settings')}>
            回退设定
          </button>
          <button
            className="btn btn--ghost btn--danger"
            onClick={() => {
              if (window.confirm('重置为内置示例？当前草稿会被覆盖（可先导出备份）。')) {
                dispatch({ type: 'resetAll' });
              }
            }}
          >
            重置示例
          </button>
        </div>
      </div>

      <details className="shared-note">
        <summary>
          <Badge tone="public">共用说明</Badge>
          <span className="muted">两条线路共用，点击展开编辑</span>
        </summary>
        <textarea
          className="editor-textarea"
          rows={3}
          value={state.sharedNote}
          onChange={(e) => dispatch({ type: 'setSharedNote', note: e.target.value })}
        />
      </details>
    </header>
  );
}
