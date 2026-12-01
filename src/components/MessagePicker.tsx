import type { MessageDef } from '../types';
import { auditMessage } from '../lib/template';

interface Props {
  messages: MessageDef[];
  activeId: string;
  onPick: (id: string) => void;
}

export function MessagePicker({ messages, activeId, onPick }: Props) {
  return (
    <nav className="message-picker" aria-label="消息选择">
      {messages.map((message) => {
        const report = auditMessage(message);
        return (
          <button
            type="button"
            key={message.id}
            className={`message-item${message.id === activeId ? ' is-active' : ''}`}
            onClick={() => onPick(message.id)}
            aria-current={message.id === activeId ? 'true' : undefined}
          >
            <span className="message-item-title">{message.title}</span>
            <span className="message-item-meta">
              {message.plural ? '随数量切换' : '单版本'}
              {report.errors > 0 ? (
                <span className="mini-count mini-error">{report.errors} 错</span>
              ) : null}
              {report.warnings > 0 ? (
                <span className="mini-count mini-warn">{report.warnings} 提醒</span>
              ) : null}
              {report.errors === 0 && report.warnings === 0 ? (
                <span className="mini-count mini-ok">通过</span>
              ) : null}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
