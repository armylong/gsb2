import { KeyView } from '../state/state.ts';

interface Props {
  keys: KeyView[];
  cols: number;
  selectedKey: string | null;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
}

const VERDICT_TEXT: Record<KeyView['verdict'], string> = {
  normal: '正常读到',
  ghost: '多读 ghost',
  missed: '漏读',
  idle: '未按',
};

/** 可点按的小键盘：单击 = 按下/松开（追加进事件序列），与接线图共享同一套键位 */
export function Keypad({ keys, cols, selectedKey, onToggle, onSelect }: Props) {
  return (
    <div className="panel">
      <div className="panel-title">
        小键盘
        <span className="hint">点键追加“按下/松开”事件，点右侧 ⓘ 追路径</span>
      </div>
      <div className="keypad" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
        {keys.map((k) => (
          <div key={k.id} className={`key-wrap ${selectedKey === k.id ? 'selected' : ''}`}>
            <button
              type="button"
              className={`key key-${k.verdict} ${k.pressed ? 'pressed' : ''} ${!k.scanned ? 'pending' : ''}`}
              onClick={() => onToggle(k.id)}
              onMouseEnter={() => onSelect(k.id)}
              onFocus={() => onSelect(k.id)}
              title={`${k.id}｜${k.scanned ? VERDICT_TEXT[k.verdict] : '本遍尚未扫到'}｜元件：${k.component}`}
            >
              <span className="key-label">{k.label}</span>
              <span className="key-id">{k.id}</span>
              {k.verdict === 'ghost' && <span className="badge badge-ghost">多读</span>}
              {k.verdict === 'missed' && <span className="badge badge-missed">漏读</span>}
            </button>
          </div>
        ))}
      </div>
      <ul className="legend">
        <li><i className="sw sw-normal" />正常读到（按了且读到）</li>
        <li><i className="sw sw-ghost" />多读（没按却读到）</li>
        <li><i className="sw sw-missed" />漏读（按了却读不到）</li>
      </ul>
    </div>
  );
}
