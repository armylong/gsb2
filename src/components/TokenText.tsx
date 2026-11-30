import type { FnNumbering, TextToken } from '../types';
import { tokenize } from '../domain/markup';

interface Props {
  text: string;
  numbering: FnNumbering;
}

/** 把含标记文本渲染为 React 节点：不可断短语 / 可断开长词 / 脚注号 */
export function TokenText({ text, numbering }: Props) {
  const tokens: TextToken[] = tokenize(text);
  return (
    <>
      {tokens.map((t, i) => {
        switch (t.kind) {
          case 'nowrap':
            return (
              <span key={i} className="token-nowrap">
                {t.value}
              </span>
            );
          case 'breakword':
            return (
              <span key={i} className="token-breakword">
                {t.value}
              </span>
            );
          case 'fnref': {
            const n = numbering.byId[t.value];
            return n === undefined ? (
              <sup key={i} className="fnref fnref-bad" title="缺少脚注定义">
                ?
              </sup>
            ) : (
              <sup key={i} className="fnref">
                {n}
              </sup>
            );
          }
          default:
            return <span key={i}>{t.value}</span>;
        }
      })}
    </>
  );
}
