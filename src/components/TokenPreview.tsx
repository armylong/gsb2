import { tokenize } from '../lib/template';

interface TokenPreviewProps {
  template: string;
  highlight?: string | null;
  dim?: boolean;
}

/** Renders `{slot}` chips above ordinary text so misplaced braces stand out in the editor. */
export function TokenPreview({ template, highlight, dim }: TokenPreviewProps) {
  const tokens = tokenize(template);
  if (tokens.length === 0) return null;
  return (
    <div className={`token-preview${dim ? ' is-dim' : ''}`} aria-label="替换位结构预览">
      {tokens.map((token, index) =>
        token.type === 'text' ? (
          <span className="token-text" key={index}>
            {token.value}
          </span>
        ) : (
          <span
            key={index}
            className={`token-chip${highlight && token.name === highlight ? ' is-target' : ''}`}
          >
            {token.raw}
          </span>
        ),
      )}
    </div>
  );
}
