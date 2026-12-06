import type { Suggestion } from '../lib/mockSuggestions'
import { AlertIcon, SpinnerIcon } from './icons'

export type SuggestionState =
  | { status: 'idle' }
  | { status: 'loading'; query: string }
  | { status: 'ready'; query: string; items: Suggestion[] }
  | { status: 'error'; query: string; message: string }

interface SuggestionPanelProps {
  listboxId: string
  state: SuggestionState
  providerName: string
  activeIndex: number
  onSelect: (suggestion: Suggestion) => void
  onHover: (index: number) => void
  onRetry: () => void
}

/** 建议下拉面板：加载 / 失败重试 / 结果列表 / 空结果四种形态 */
export function SuggestionPanel({
  listboxId,
  state,
  providerName,
  activeIndex,
  onSelect,
  onHover,
  onRetry,
}: SuggestionPanelProps) {
  return (
    <div className="sug-panel" role="presentation">
      <div className="sug-panel__head">
        <span className="sug-panel__source">
          <span className="sug-panel__source-dot" />
          {providerName}
        </span>
        {state.status === 'loading' && (
          <span className="sug-panel__state-text sug-panel__state-text--loading">
            <SpinnerIcon /> 慢回复检索中…
          </span>
        )}
        {state.status === 'ready' && <span className="sug-panel__count">{state.items.length} 条建议</span>}
        {state.status === 'error' && (
          <span className="sug-panel__state-text sug-panel__state-text--error">
            <AlertIcon /> 建议不可用
          </span>
        )}
      </div>

      {state.status === 'loading' && (
        <div className="sug-panel__body" role="status">
          <div className="sug-skeleton" aria-hidden="true">
            <span className="sug-skeleton__bar sug-skeleton__bar--wide" />
            <span className="sug-skeleton__bar" />
            <span className="sug-skeleton__bar sug-skeleton__bar--narrow" />
          </div>
          <p className="sug-panel__tip">模拟网络延迟，旧请求的结果会被丢弃，不会串到当前输入</p>
        </div>
      )}

      {state.status === 'error' && (
        <div className="sug-panel__body sug-panel__body--error" role="alert">
          <p className="sug-panel__error-msg">{state.message}</p>
          <button type="button" className="btn btn--small btn--outline" onClick={onRetry}>
            重新请求建议
          </button>
        </div>
      )}

      {state.status === 'ready' && state.items.length === 0 && (
        <div className="sug-panel__body">
          <p className="sug-panel__empty">
            词库里没有「{state.query}」相关的常用名。
            <br />
            直接回车，就可以把它作为自造短名加入。
          </p>
        </div>
      )}

      {state.status === 'ready' && state.items.length > 0 && (
        <div className="sug-list" role="listbox" id={listboxId} aria-label={`${providerName}建议`}>
          {state.items.map((item, index) => {
            const active = index === activeIndex
            return (
              <div
                key={item.key}
                id={`${listboxId}-opt-${index}`}
                role="option"
                aria-selected={active}
                className={`sug-option${active ? ' is-active' : ''}`}
                // 阻止 mousedown 抢走输入框焦点，保证点击后输入框仍可继续键盘操作
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onHover(index)}
                onClick={() => onSelect(item)}
              >
                <span className="sug-option__main">
                  <span className="sug-option__label">{item.label}</span>
                  <span
                    className={`sug-option__badge sug-option__badge--${item.matchKind}`}
                    title={item.canonicalName ? `归并到规范项：${item.canonicalName}` : '自造名'}
                  >
                    {item.matchKind === 'canonical'
                      ? '规范名'
                      : item.matchKind === 'synonym'
                        ? '同义名'
                        : item.matchKind === 'pool'
                          ? '别名库'
                          : '自造'}
                  </span>
                </span>
                <span className="sug-option__detail">{item.detail}</span>
              </div>
            )
          })}
        </div>
      )}

      <div className="sug-panel__foot">
        <kbd>↑</kbd>
        <kbd>↓</kbd> 选择
        <kbd>Enter</kbd> 加入
        <kbd>Esc</kbd> 收起
      </div>
    </div>
  )
}
