import type { ComponentType, KeyComponent } from '../model/types.ts';

interface Props {
  components: KeyComponent;
  selectedKey: string | null;
  onGlobal: (c: ComponentType) => void;
  onKeyComponent: (id: string, c: ComponentType) => void;
  onReset: () => void;
}

const OPTIONS: { value: ComponentType; name: string; hint: string }[] = [
  { value: 'none', name: '无元件（裸开关）', hint: '双向导通，多键同按可能 ghost' },
  { value: 'diode-r2c', name: '二极管 行→列', hint: '常见装法：阳极接行、阴极接列' },
  { value: 'diode-c2r', name: '二极管 列→行', hint: '装反的方向，会导致漏读' },
];

/** 全局保护元件切换 + 单个键的元件方向更换 */
export function ComponentPanel({ components, selectedKey, onGlobal, onKeyComponent, onReset }: Props) {
  const overrideCount = Object.keys(components.overrides).length;
  return (
    <div className="panel">
      <div className="panel-title">
        保护元件
        <span className="hint">方向限制只允许电流单向通过</span>
      </div>

      <fieldset className="comp-group">
        <legend>全部键统一更换</legend>
        {OPTIONS.map((o) => (
          <label key={o.value} className={`radio ${components.global === o.value ? 'radio-on' : ''}`}>
            <input
              type="radio"
              name="global-component"
              checked={components.global === o.value}
              onChange={() => onGlobal(o.value)}
            />
            <span>
              <strong>{o.name}</strong>
              <em>{o.hint}</em>
            </span>
          </label>
        ))}
      </fieldset>

      <fieldset className="comp-group">
        <legend>单个键更换{selectedKey ? `（当前选中 ${selectedKey}）` : '（先在图上选一个键）'}</legend>
        <div className="seg">
          {OPTIONS.map((o) => {
            const active = selectedKey
              ? (components.overrides[selectedKey] ?? components.global) === o.value
              : false;
            return (
              <button
                key={o.value}
                type="button"
                disabled={!selectedKey}
                className={active ? 'chip chip-on' : 'chip'}
                onClick={() => selectedKey && onKeyComponent(selectedKey, o.value)}
                title={o.hint}
              >
                {o.name}
              </button>
            );
          })}
        </div>
        <div className="override-info">
          已有 {overrideCount} 个单键覆盖
          <button type="button" className="link-btn" onClick={onReset} disabled={overrideCount === 0}>
            全部清除覆盖
          </button>
        </div>
      </fieldset>
    </div>
  );
}
