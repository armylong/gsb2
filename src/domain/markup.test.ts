import { describe, expect, it } from 'vitest';
import {
  collectFnRefs,
  renumberFootnotes,
  stripMarkers,
  tokenize,
} from './markup';

describe('tokenize 文本标记解析', () => {
  it('解析普通文本、不可断短语、可断开长词与脚注号', () => {
    const tokens = tokenize(
      '普通 {{不可断短语}} 与 <<可断开的超长单词>> 脚注[[fn:f1]]结尾',
    );
    expect(tokens).toEqual([
      { kind: 'text', value: '普通 ' },
      { kind: 'nowrap', value: '不可断短语' },
      { kind: 'text', value: ' 与 ' },
      { kind: 'breakword', value: '可断开的超长单词' },
      { kind: 'text', value: ' 脚注' },
      { kind: 'fnref', value: 'f1' },
      { kind: 'text', value: '结尾' },
    ]);
  });

  it('无标记时返回单个 text token', () => {
    expect(tokenize('纯文本')).toEqual([{ kind: 'text', value: '纯文本' }]);
  });

  it('未闭合标记按普通文本处理', () => {
    expect(tokenize('只有 {{ 未闭合')).toEqual([
      { kind: 'text', value: '只有 {{ 未闭合' },
    ]);
  });

  it('stripMarkers 去掉标记后得到完整可编辑文本，脚注号不进正文', () => {
    const raw = '标题{{紧连词}}中段<<断词>>[[fn:x]]尾';
    expect(stripMarkers(raw)).toBe('标题紧连词中段断词尾');
  });

  it('collectFnRefs 保序去重', () => {
    expect(collectFnRefs('[[fn:a]]x[[fn:b]][[fn:a]]')).toEqual(['a', 'b']);
  });
});

describe('renumberFootnotes 脚注从头重新编号', () => {
  it('按首次出现顺序从 1 编号', () => {
    const n = renumberFootnotes([
      '见[[fn:z]]与[[fn:a]]',
      '另一段[[fn:m]]，再引[[fn:z]]',
    ]);
    expect(n.orderedIds).toEqual(['z', 'a', 'm']);
    expect(n.byId).toEqual({ z: 1, a: 2, m: 3 });
  });

  it('模拟成组移动：段落交换顺序后编号自动重排', () => {
    const before = renumberFootnotes(['[[fn:f1]]', '[[fn:f2]]', '[[fn:f3]]']);
    expect(before.byId).toEqual({ f1: 1, f2: 2, f3: 3 });

    // 第一段移到第二段之后
    const moved = ['[[fn:f2]]', '[[fn:f1]]', '[[fn:f3]]'];
    const after = renumberFootnotes(moved);
    expect(after.byId).toEqual({ f2: 1, f1: 2, f3: 3 });
  });
});
