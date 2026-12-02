import { useMotionSettings, type OverrideChoice } from '../motion/MotionSettings';
import { MotionProbe } from './MotionProbe';
import { Icon } from './Icon';

const CHOICES: Array<{ value: OverrideChoice; label: string; desc: string }> = [
  { value: 'system', label: '跟随系统', desc: '读取 prefers-reduced-motion' },
  { value: 'full', label: '完整动效', desc: '强制播放全部过渡' },
  { value: 'reduced', label: '减少动态', desc: '运动归零、即时落点' },
];

export function SettingsPanel() {
  const { override, systemReduced, effective, setOverride } = useMotionSettings();

  return (
    <section className="panel" id="settings" aria-labelledby="settings-title">
      <div className="panel__head">
        <div>
          <h2 className="panel__title" id="settings-title">
            <Icon name="sliders" size={19} />
            动效设置 · 系统跟随与本页覆盖
          </h2>
          <p className="panel__desc">
            默认实时跟随操作系统的「减少动态效果」；也可以在这里强制覆盖。
            下方探针使用同一套带令牌的补间引擎，可在动画中途切换，验证当前操作仍有明确落点。
          </p>
        </div>
      </div>

      <div className="settings-grid">
        <div className="settings-block">
          <h3>本页动效覆盖</h3>
          <p className="hint">选择会保存在本地；切换瞬间写入状态记录。</p>

          <span className="sys-readout" data-reduced={systemReduced}>
            <span className="live-dot" aria-hidden="true" />
            系统偏好：{systemReduced ? '减少动态（reduce）' : '完整动效（no-preference）'}
            {override === 'system' ? ` · 当前生效：${effective === 'reduced' ? '减少' : '完整'}` : ''}
          </span>

          <div
            className="segmented"
            role="radiogroup"
            aria-label="动效覆盖设置"
            onKeyDown={(event) => {
              // 方向键在三个单选项之间移动
              const order: OverrideChoice[] = ['system', 'full', 'reduced'];
              const current = order.indexOf(override);
              let next = current;
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                next = (current + 1) % order.length;
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                next = (current - 1 + order.length) % order.length;
              } else {
                return;
              }
              event.preventDefault();
              setOverride(order[next]!);
              const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>(
                '[role="radio"]',
              );
              buttons[next]?.focus();
            }}
          >
            {CHOICES.map((choice) => (
              <button
                key={choice.value}
                type="button"
                role="radio"
                aria-checked={override === choice.value}
                tabIndex={override === choice.value ? 0 : -1}
                className="segmented__btn"
                title={choice.desc}
                onClick={() => setOverride(choice.value)}
              >
                {choice.label}
              </button>
            ))}
          </div>

          <p className="settings-note">
            对照区的 A/B 两栏是<strong>固定实验变量</strong>（左=完整动效基准，右=减少动态），
            不会被覆盖开关改写，以便随时并排比较；顶部覆盖开关作用于本页设置驱动的探针与外壳，
            每栏列头的「完整 / 减少」小开关则可单独对该栏做中途切换压力测试。
          </p>
        </div>

        <div className="settings-block">
          <h3>中途切换落点探针</h3>
          <p className="hint">
            点「播放位移」，在约 1.4 秒动画进行中切换左侧覆盖开关，观察标记是否立刻停在终点。
          </p>
          <MotionProbe />
        </div>
      </div>
    </section>
  );
}
