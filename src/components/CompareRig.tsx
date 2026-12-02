import type { ExampleId } from '../engine/timing';
import { EXAMPLE_META } from '../engine/timing';
import { dispatchPair, stageId, stageRegistry } from '../state/registry';
import { ViewsStage } from '../examples/ViewsStage';
import { ExpandStage } from '../examples/ExpandStage';
import { ToastStage } from '../examples/ToastStage';
import { VIEWS } from '../examples/content';
import { Icon } from './Icon';

function ResetPairButton({ example }: { example: ExampleId }) {
  return (
    <button
      type="button"
      className="btn btn--sm btn--ghost"
      onClick={() => {
        stageRegistry.dispatch(stageId(example, 'full'), { type: 'reset' });
        stageRegistry.dispatch(stageId(example, 'reduced'), { type: 'reset' });
      }}
    >
      <Icon name="reset" size={13} />
      重置两栏
    </button>
  );
}

function SyncToolbar({ example }: { example: ExampleId }) {
  if (example === 'views') {
    return (
      <div className="sync-bar" role="group" aria-label="视图切换同步操作">
        <span className="sync-bar__label">同步触发两栏</span>
        {VIEWS.map((view, index) => (
          <button
            key={view.id}
            type="button"
            className="btn btn--sm"
            onClick={() => dispatchPair('views', { type: 'select', index, source: '同步工具条' })}
          >
            <Icon name={view.icon} size={13} />
            {view.label}
          </button>
        ))}
        <button
          type="button"
          className="btn btn--sm btn--primary"
          onClick={() => dispatchPair('views', { type: 'replay', source: '同步工具条·重播' })}
        >
          <Icon name="replay" size={13} />
          重播动画
        </button>
        <ResetPairButton example={example} />
      </div>
    );
  }

  if (example === 'expand') {
    return (
      <div className="sync-bar" role="group" aria-label="展开内容同步操作">
        <span className="sync-bar__label">同步触发两栏</span>
        <button
          type="button"
          className="btn btn--sm btn--primary"
          onClick={() => dispatchPair('expand', { type: 'expandAll', source: '同步工具条·全部展开' })}
        >
          <Icon name="list" size={13} />
          全部展开
        </button>
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => dispatchPair('expand', { type: 'collapseAll', source: '同步工具条·全部收起' })}
        >
          <Icon name="close" size={13} />
          全部收起
        </button>
        <ResetPairButton example={example} />
      </div>
    );
  }

  return (
    <div className="sync-bar" role="group" aria-label="临时提示同步操作">
      <span className="sync-bar__label">同步触发两栏</span>
      <button
        type="button"
        className="btn btn--sm btn--primary"
        onClick={() => dispatchPair('toast', { type: 'show', source: '同步工具条·发提示' })}
      >
        <Icon name="bell" size={13} />
        同步发一条
      </button>
      <button
        type="button"
        className="btn btn--sm"
        onClick={() => dispatchPair('toast', { type: 'burst', count: 3, source: '同步工具条·连发' })}
      >
        <Icon name="list" size={13} />
        同步连发 3 条
      </button>
      <ResetPairButton example={example} />
    </div>
  );
}

export function CompareRig({ example }: { example: ExampleId }) {
  const meta = EXAMPLE_META[example];
  return (
    <section className="example-card" id={meta.anchor} aria-labelledby={`${meta.anchor}-title`}>
      <header className="example-card__head">
        <div className="example-card__titlewrap">
          <span className="example-card__index" aria-hidden="true">
            {meta.index}
          </span>
          <div>
            <h2 id={`${meta.anchor}-title`}>{meta.title}</h2>
            <p className="example-card__sub">{meta.subtitle}</p>
          </div>
        </div>
        <SyncToolbar example={example} />
      </header>

      <div className="compare-grid">
        {example === 'views' && (
          <>
            <ViewsStage side="full" />
            <ViewsStage side="reduced" />
          </>
        )}
        {example === 'expand' && (
          <>
            <ExpandStage side="full" />
            <ExpandStage side="reduced" />
          </>
        )}
        {example === 'toast' && (
          <>
            <ToastStage side="full" />
            <ToastStage side="reduced" />
          </>
        )}
      </div>

      <p className="compare-hint">
        <Icon name="keyboard" size={15} />
        <span>
          <strong>怎么对照：</strong>
          用上方工具条让两栏收到同一操作；也可以直接在任意一栏单独点击 / 键盘操作。
          两栏逻辑状态一致、内容一致，差别只在运动表达；每栏列头还能单独切换剖面做中途切换测试。
        </span>
      </p>
    </section>
  );
}
