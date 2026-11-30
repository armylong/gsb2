import { useRuntime, useRuntimeState } from '../state/RuntimeContext';
import type { ControlDef, RegionDef } from '../core/types';

const REGION_TAG: Record<RegionDef['role'], string> = {
  banner: 'header',
  navigation: 'nav',
  main: 'main',
  complementary: 'aside',
  contentinfo: 'footer',
  group: 'section',
};

const CONTROL_TAG: Record<ControlDef['type'], string> = {
  button: 'button',
  link: 'a',
  textbox: 'input',
  checkbox: 'input',
  radio: 'input',
  tab: 'button',
};

function ControlView({ control }: { control: ControlDef }) {
  const runtime = useRuntime();
  const state = useRuntimeState(runtime);
  const available = runtime.isControlAvailable(control);
  const focused = state.focusId === control.id;
  const removed = state.removedIds.includes(control.id);
  const hidden = state.hiddenIds.includes(control.id);
  const Tag = CONTROL_TAG[control.type] as 'button';

  const commonProps = {
    'data-control-id': control.id,
    'data-region': control.regionId,
    className: [
      'pc-control',
      `pc-control--${control.type}`,
      focused ? 'is-focused' : '',
      removed ? 'is-removed' : '',
      hidden ? 'is-hidden' : '',
    ]
      .filter(Boolean)
      .join(' '),
    tabIndex: available ? 0 : -1,
    'aria-hidden': available ? undefined : true,
    'aria-label': control.label,
    onClick: () => {
      if (!available) return;
      runtime.setFocus(control.id);
      runtime.executeAction('Enter');
    },
  } as const;

  if (control.type === 'textbox') {
    return (
      <label className="pc-field">
        <span>{control.label}</span>
        <input
          {...commonProps}
          type="text"
          readOnly
          onFocus={() => runtime.setFocus(control.id)}
        />
      </label>
    );
  }
  if (control.type === 'checkbox') {
    return (
      <label className="pc-field pc-field--check">
        <input
          {...commonProps}
          type="checkbox"
          onFocus={() => runtime.setFocus(control.id)}
        />
        <span>{control.label}</span>
      </label>
    );
  }
  if (control.type === 'radio') {
    return (
      <label className="pc-field pc-field--check">
        <input
          {...commonProps}
          type="radio"
          name={control.groupId}
          onFocus={() => runtime.setFocus(control.id)}
        />
        <span>{control.label}</span>
      </label>
    );
  }
  if (control.type === 'link') {
    return (
      <a
        {...commonProps}
        href="#practice"
        onFocus={() => runtime.setFocus(control.id)}
        onClick={(e) => {
          e.preventDefault();
          commonProps.onClick();
        }}
      >
        {control.label}
      </a>
    );
  }
  return (
    <Tag {...commonProps} onFocus={() => runtime.setFocus(control.id)} type="button">
      {control.label}
    </Tag>
  );
}

function RegionView({ region }: { region: RegionDef }) {
  const runtime = useRuntime();
  const state = useRuntimeState(runtime);
  const controls = runtime.config.controls.filter((c) => c.regionId === region.id);
  const visibleControls = controls.filter((c) => !state.removedIds.includes(c.id));
  const Tag = REGION_TAG[region.role] as 'section';

  return (
    <Tag
      className="pc-region"
      data-region-id={region.id}
      aria-label={region.label}
      role={region.role === 'group' ? 'group' : undefined}
    >
      <h3 className="pc-region__title">
        <span className="pc-region__role">{region.role}</span>
        {region.label}
      </h3>
      <div className="pc-region__body">
        {visibleControls.map((c) => (
          <ControlView key={c.id} control={c} />
        ))}
        {visibleControls.length === 0 && (
          <p className="pc-region__empty">（区域内控件均已移除）</p>
        )}
      </div>
    </Tag>
  );
}

function DialogLayer({ dialogId }: { dialogId: string }) {
  const runtime = useRuntime();
  const state = useRuntimeState(runtime);
  const dialog = runtime.config.dialogs.find((d) => d.id === dialogId);
  const depth = state.openDialogs.indexOf(dialogId);
  if (!dialog || depth === -1) return null;
  const regions = runtime.config.regions.filter((r) => r.dialogId === dialogId);

  return (
    <div className="pc-dialog-layer" style={{ zIndex: 10 + depth }}>
      <div
        className="pc-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={dialog.label}
        data-dialog-id={dialog.id}
      >
        <h2 className="pc-dialog__title">
          {dialog.label}
          <span className="pc-dialog__depth">弹窗层级 {depth + 1}</span>
        </h2>
        {regions.map((r) => (
          <RegionView key={r.id} region={r} />
        ))}
      </div>
    </div>
  );
}

/** 练习页面：渲染底层分区与当前弹窗栈，焦点环跟随运行时状态 */
export function PracticePage() {
  const runtime = useRuntime();
  const state = useRuntimeState(runtime);
  const baseRegions = runtime.config.regions.filter((r) => !r.dialogId);

  return (
    <div className="practice" data-testid="practice-page">
      <div className={`practice__base ${state.openDialogs.length ? 'is-modal' : ''}`}>
        {baseRegions.map((r) => (
          <RegionView key={r.id} region={r} />
        ))}
      </div>
      {state.openDialogs.map((id) => (
        <DialogLayer key={id} dialogId={id} />
      ))}
      <div className="practice__status" aria-live="polite">
        当前焦点：
        <strong data-testid="focus-status">
          {state.focusId
            ? `${state.focusId}（${state.snapshot.regionLabel ?? '—'}）`
            : 'body（无焦点）'}
        </strong>
        {state.openDialogs.length > 0 && (
          <span className="practice__dialog-stack">
            弹窗栈：{state.openDialogs.join(' → ')}
          </span>
        )}
      </div>
    </div>
  );
}
