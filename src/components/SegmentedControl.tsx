import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import './SegmentedControl.css';

/**
 * 分段控件里的一个选项。value 是参与表单提交的实际取值。
 */
export interface SegmentOption<T extends string = string> {
  value: T;
  label: string;
  /** 该段是否单独禁用。 */
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  /** 字段名：作为 name 渲染到内部原生 input 上，直接参与 FormData。 */
  name: string;
  options: ReadonlyArray<SegmentOption<T>>;
  /** 初始值（非受控语义：form.reset() 会回到它）。 */
  defaultValue?: '' | T;
  /** 必填：交给浏览器做约束校验（由组内隐藏的代理 checkbox 承接）。 */
  required?: boolean;
  /** 允许清空：渲染一个组外的“清除选择”按钮，把值还原为空串。 */
  allowClear?: boolean;
  /** 整组禁用（外层 <fieldset disabled> 时同样生效，二者可以叠加）。 */
  disabled?: boolean;
  /** 字段的可读名称，用于必填校验气泡与代理控件的无障碍名。 */
  fieldLabel?: string;
  clearLabel?: string;
  /** 外部标签元素的 id，控件内部不写死任何文案。 */
  'aria-labelledby'?: string;
  /** 外部辅助说明元素的 id。 */
  'aria-describedby'?: string;
  /** 没有外部标签时的兜底名称。 */
  'aria-label'?: string;
  className?: string;
}

/**
 * 可复用的“采集方式”分段控件。
 *
 * 实现要点：
 *  - 每一段都是真正的 <input type="radio">（非受控，defaultChecked 给起始值），
 *    提交值、:invalid、form.reset() 全部走浏览器原生行为；
 *  - Tab 只在组内停留一次，方向键在段间移动（roving tabindex 由浏览器原生保证，
 *    且自动跳过禁用段），回车/空格选择，另补 Home/End；
 *  - 外层 <fieldset disabled> 通过 MutationObserver 被感知，再由本组件把组内
 *    控件真正置为 disabled（浏览器只级联“不可交互/不提交”，不会同步 .disabled 属性）。
 *
 * 校验代理（proxy）：浏览器规定“被禁用的控件不参与约束校验（willValidate=false）”，
 * 而普通 radio 在唯一选中段被禁用后又不会触发 required（同组仍有 checked）。
 * 这里放一个视觉隐藏、同名、始终启用的 <input type="checkbox" required>：
 *  - 存在有效可见选择时勾选它 → 满足 required，且勾选态才会进 FormData，
 *    所以再用 disabled 让它“勾选也不提交”，避免污染业务字段；
 *  - 没有有效可见选择时取消勾选 → valueMissing，浏览器弹原生提示并定位；
 * 它不在 tab 序列、不属于 radiogroup，正常取值时被禁用而不进 FormData。
 */
export function SegmentedControl<T extends string = string>({
  name,
  options,
  defaultValue = '',
  required = false,
  allowClear = false,
  disabled = false,
  fieldLabel = name,
  clearLabel = '清除选择',
  className,
  ...ariaProps
}: SegmentedControlProps<T>) {
  const reactId = useId();
  const groupId = `seg-${reactId.replace(/[:]/g, '')}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const proxyRef = useRef<HTMLInputElement>(null);
  // value 仅用于驱动 React 侧的派生视觉；可见 radio 的真实 checked 保存在 DOM 上。
  const [value, setValue] = useState<'' | T>(defaultValue);
  const [invalid, setInvalid] = useState(false);
  // 外层 fieldset 的禁用状态（浏览器不会同步到子控件 .disabled，需要自己感知）。
  const [fieldsetDisabled, setFieldsetDisabled] = useState(false);

  // 监听最近的 fieldset 的 disabled 变化。
  useEffect(() => {
    const root = rootRef.current;
    const fieldset = root?.closest('fieldset');
    if (!fieldset) return;
    const sync = () => setFieldsetDisabled(fieldset.disabled);
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(fieldset, { attributes: true, attributeFilter: ['disabled'] });
    return () => observer.disconnect();
  }, []);

  const groupDisabled = disabled || fieldsetDisabled;
  const selectedOption = options.find((opt) => opt.value === value);
  const selectedUnavailable =
    value !== '' && Boolean(groupDisabled || selectedOption?.disabled);

  // 存在“可用且选中”的可见段时，代理满足 required；否则取消勾选触发 valueMissing。
  const hasValidSelection = value !== '' && !selectedUnavailable;

  // 同步代理 checkbox：
  //  - 有效选择存在：勾选并 disabled（满足 required，且不进 FormData 污染业务值）；
  //  - 无有效选择：取消勾选并保持 enabled（参与校验，命中 valueMissing）。
  // 同时用 setCustomValidity 把浏览器通用的“请选中此框”换成贴合分段控件的文案，
  // 气泡、定位等原生行为保持不变。
  useEffect(() => {
    const proxy = proxyRef.current;
    if (!proxy) return;
    proxy.checked = hasValidSelection;
    proxy.disabled = hasValidSelection;
    if (required && !hasValidSelection) {
      proxy.setCustomValidity(`请选择${fieldLabel ? `「${fieldLabel}」` : '一个选项'}`);
    } else {
      proxy.setCustomValidity('');
    }
  }, [hasValidSelection, required, fieldLabel]);

  // 原生 form.reset() 不触发 React 的 onChange。监听 reset 把派生状态
  // 还原到 defaultValue；可见 radio 的 checked 已由浏览器按 defaultChecked 复位。
  useEffect(() => {
    const root = rootRef.current;
    const form = root?.closest('form');
    if (!root || !form) return;
    const handleReset = () => {
      setValue(defaultValue);
      setInvalid(false);
    };
    form.addEventListener('reset', handleReset);
    return () => form.removeEventListener('reset', handleReset);
  }, [defaultValue]);

  const handleChange = (next: T) => {
    setValue(next);
    setInvalid(false);
  };

  const handleInvalid = (_event: FormEvent<HTMLInputElement>) => {
    // 不 preventDefault：保留浏览器原生的校验气泡与自动定位，
    // 只额外给整组加上 invalid 视觉态和内联提示。
    setInvalid(true);
  };

  // 浏览器校验失败会聚焦代理；把焦点转交给第一个可见可用段，
  // 让“定位到对应控件”落在用户看得见的分段上，气泡仍锚定在本组。
  const handleProxyFocus = () => {
    const firstEnabled = rootRef.current?.querySelector<HTMLInputElement>(
      `input[name="${name}"]:not(:disabled):not([data-proxy])`,
    );
    firstEnabled?.focus();
  };

  const handleClear = () => {
    const root = rootRef.current;
    if (!root) return;
    root
      .querySelectorAll<HTMLInputElement>(
        `input[name="${name}"]:checked:not([data-proxy])`,
      )
      .forEach((input) => {
        input.checked = false;
      });
    setValue('');
    root
      .querySelector<HTMLInputElement>(
        `input[name="${name}"]:not(:disabled):not([data-proxy])`,
      )
      ?.focus();
  };

  // 方向键移动完全交给浏览器原生 radio 行为（自动跳过禁用段），
  // 这里只补 Home/End 两个便利键。
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Home' && event.key !== 'End') return;
    const enabledInputs = Array.from(
      rootRef.current?.querySelectorAll<HTMLInputElement>(
        `input[name="${name}"]:not(:disabled):not([data-proxy])`,
      ) ?? [],
    );
    if (enabledInputs.length === 0) return;
    event.preventDefault();
    const target =
      event.key === 'Home'
        ? enabledInputs[0]
        : enabledInputs[enabledInputs.length - 1];
    target.focus();
    target.click(); // 走原生 click：同步 checked 并触发 change
  };

  return (
    <div
      className={[
        'seg',
        invalid ? 'seg--invalid' : '',
        selectedUnavailable ? 'seg--selection-disabled' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-disabled={groupDisabled ? '' : undefined}
    >
      {/* 校验代理仅在 required 时渲染：不进 tab 序列、不属于 radiogroup；
          有效选择时勾选并禁用，无选择时启用且未勾选以触发原生 valueMissing */}
      {required && (
        <input
          ref={proxyRef}
          type="checkbox"
          name={name}
          data-proxy=""
          required
          defaultChecked={hasValidSelection}
          tabIndex={-1}
          aria-label={`${fieldLabel}（必选校验项）`}
          className="seg__proxy"
          onInvalid={handleInvalid}
          onFocus={handleProxyFocus}
        />
      )}

      <div
        ref={rootRef}
        id={groupId}
        className="seg__group"
        role="radiogroup"
        aria-label={ariaProps['aria-label']}
        aria-labelledby={ariaProps['aria-labelledby']}
        aria-describedby={ariaProps['aria-describedby']}
        aria-required={required || undefined}
        aria-invalid={invalid || undefined}
        aria-disabled={groupDisabled || undefined}
      >
        {options.map((opt) => {
          const checked = value === opt.value;
          const optionDisabled = groupDisabled || Boolean(opt.disabled);
          const inputId = `${groupId}-${opt.value}`;
          return (
            <label
              key={opt.value}
              className={[
                'seg__item',
                checked ? 'seg__item--checked' : '',
                optionDisabled ? 'seg__item--disabled' : '',
                checked && optionDisabled ? 'seg__item--checked-disabled' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              htmlFor={inputId}
            >
              <input
                id={inputId}
                type="radio"
                name={name}
                value={opt.value}
                defaultChecked={defaultValue === opt.value}
                disabled={optionDisabled}
                onChange={() => handleChange(opt.value)}
                onKeyDown={handleKeyDown}
                className="seg__input"
              />
              <span className="seg__label">{opt.label}</span>
              {checked && optionDisabled && (
                <span className="seg__stale-badge" aria-hidden="true">
                  已失效
                </span>
              )}
            </label>
          );
        })}
      </div>

      {selectedUnavailable && (
        <p className="seg__stale-note" role="status">
          之前选中的「{selectedOption?.label}」当前不可用，提交时该字段不会带值
          {required ? '，必填校验会拦下本次提交并提示重新选择' : ''}。
        </p>
      )}
      {invalid && (
        <p className="seg__error" role="alert">
          请选择{fieldLabel ? `「${fieldLabel}」` : '一个选项'}。
        </p>
      )}
      {allowClear && (
        <button
          type="button"
          className="seg__clear"
          onClick={handleClear}
          disabled={groupDisabled || value === ''}
        >
          {clearLabel}
        </button>
      )}
    </div>
  );
}
