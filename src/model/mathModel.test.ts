import { describe, expect, it } from 'vitest'
import {
  Cursor,
  RowNode,
  emptyDoc,
  findEmptySlot,
  fraction,
  paren,
  power,
  row,
  text,
} from './mathModel'
import { parseText, serialize } from './textCodec'
import {
  EditorState,
  backspace,
  forwardDelete,
  insertStructure,
  insertText,
  moveDown,
  moveLeft,
  moveRight,
  moveUp,
  wrapSelection,
} from './commands'

function stateOf(doc: RowNode): EditorState {
  return { doc, cursor: { path: [], index: doc.children.length }, selection: null }
}

function type(s: EditorState, chars: string): EditorState {
  return chars.split('').reduce((acc, ch) => insertText(acc, ch), s)
}

describe('序列化与解析往返', () => {
  // 往返稳定性：导出 → 贴回解析 → 再导出，字符串完全一致
  const stable = (doc: RowNode) => {
    const once = serialize(doc)
    return serialize(parseText(once))
  }

  it('简单字符与四则符号', () => {
    const d = type(stateOf(emptyDoc()), 'a+b*2-3')
    expect(serialize(d.doc)).toBe('a+b*2-3')
    expect(stable(d.doc)).toBe('a+b*2-3')
  })

  it('分数：分子里的加减要带括号，和外面的运算分清', () => {
    // (a+b)/(c-d) 再 +1
    const d = row([
      fraction(row([text('a'), text('+'), text('b')]), row([text('c'), text('-'), text('d')])),
      text('+1'),
    ])
    const out = serialize(d)
    // 分子分母整体带括号，与外层 +1 分清
    expect(out).toBe('(a+b)/(c-d)+1')
    const back = parseText(out)
    expect(back.children[0].kind).toBe('fraction')
    expect(stable(d)).toBe(out)
  })

  it('单字符分子分母不加多余括号', () => {
    const d = row([fraction(row([text('a')]), row([text('b')]))])
    expect(serialize(d)).toBe('a/b')
    expect(stable(d)).toBe('a/b')
  })

  it('连分数左结合且能往返', () => {
    const d = parseText('a/b/c')
    expect(d.children[0].kind).toBe('fraction')
    if (d.children[0].kind === 'fraction') {
      expect(d.children[0].numerator.children[0].kind).toBe('fraction')
    }
    // 嵌套分数再导出会带消歧括号，重新解析回来仍是同一棵树
    expect(stable(d)).toBe(serialize(d))
  })

  it('乘方与分数互嵌的三层结构', () => {
    // (a/b)^2 的底数是分数
    const d = row([power(row([fraction(row([text('a')]), row([text('b')]))]), row([text('2')]))])
    const out = serialize(d)
    expect(out).toBe('(a/b)^2')
    const back = parseText(out)
    expect(back.children[0].kind).toBe('power')
    expect(stable(d)).toBe(out)
  })

  it('指数含加法要带括号', () => {
    const d = row([
      power(row([text('x')]), row([text('n'), text('+'), text('1')])),
    ])
    expect(serialize(d)).toBe('x^(n+1)')
    expect(stable(d)).toBe('x^(n+1)')
  })

  it('括号结构保留', () => {
    const d = row([
      text('2*'),
      paren(row([text('a'), text('+'), text('b')])),
    ])
    expect(serialize(d)).toBe('2*(a+b)')
    expect(stable(d)).toBe('2*(a+b)')
  })

  it('分数嵌套乘方再嵌套分数的往返', () => {
    const d = row([
      fraction(
        row([power(row([text('x')]), row([text('2')])), text('+1')]),
        row([fraction(row([text('a')]), row([text('b')]))]),
      ),
    ])
    const out = serialize(d)
    expect(out).toBe('(x^2+1)/(a/b)')
    // 三层嵌套：导出再贴回，再导出仍是同一个式子
    expect(stable(d)).toBe(out)
    const back = parseText(out)
    expect(back.children[0].kind).toBe('fraction')
  })
})

describe('解析错误带位置且保留原式由调用方处理', () => {
  const expectError = (input: string, pos: number) => {
    try {
      parseText(input)
      throw new Error('应当抛错')
    } catch (e) {
      const err = e as { position: number }
      expect(err.position).toBe(pos)
    }
  }

  it('不认识的字符', () => expectError('a@b', 1))
  it('缺分母', () => expectError('a/', 1))
  it('缺指数', () => expectError('a^', 1))
  it('运算符左边缺内容', () => expectError('*a', 0))
  it('括号不闭合', () => expectError('(a+b', 0))
  it('多余右括号', () => expectError('a)', 1))
})

describe('插入与空槽', () => {
  it('插入分数后两个槽都在，空槽可被 findEmptySlot 找到', () => {
    let s = stateOf(emptyDoc())
    s = insertStructure(s, 'fraction')
    expect(findEmptySlot(s.doc)).not.toBeNull()
    // 光标在分子
    expect(s.cursor.path).toEqual([0, 'numerator'])
    s = insertText(s, 'a')
    // 下到分母
    s = moveDown(s)
    s = insertText(s, 'b')
    expect(findEmptySlot(s.doc)).toBeNull()
    expect(serialize(s.doc)).toBe('a/b')
  })

  it('插入乘方：光标进指数，左方向键能走回底数再走出外层', () => {
    let s = stateOf(emptyDoc())
    s = insertText(s, 'x')
    s = insertStructure(s, 'power')
    expect(s.cursor.path).toEqual([1, 'exponent'])
    s = insertText(s, '2')
    // 指数末尾按左 → 指数开头（节点粒度，一步到文本块左边）
    s = moveLeft(s)
    expect(s.cursor.path).toEqual([1, 'exponent'])
    expect(s.cursor.index).toBe(0)
    // 再按左 → 底数（空槽，index 0）
    s = moveLeft(s)
    expect(s.cursor.path).toEqual([1, 'base'])
    expect(s.cursor.index).toBe(0)
    // 再按左 → 外层结构左边，全程不跳符号
    s = moveLeft(s)
    expect(s.cursor.path).toEqual([])
    expect(s.cursor.index).toBe(1)
    // 右边回去时逐槽进入
    s = moveRight(s)
    expect(s.cursor.path).toEqual([1, 'base'])
    expect(s.cursor.index).toBe(0)
  })
  it('分母开头按左先进分子，再按才回到分数左侧，不跳过分数', () => {
    let s = stateOf(emptyDoc())
    s = type(s, '1+')
    s = insertStructure(s, 'fraction')
    s = insertText(s, 'a')
    s = moveDown(s)
    // 分母开头
    s = { ...s, cursor: { path: s.cursor.path, index: 0 } }
    // 第一步：进分子末尾
    s = moveLeft(s)
    expect(s.cursor.path).toEqual([1, 'numerator'])
    // 第二步：分子开头再按左，回到外层分数左侧
    s = { ...s, cursor: { path: s.cursor.path, index: 0 } }
    s = moveLeft(s)
    expect(s.cursor.path).toEqual([])
    expect(s.cursor.index).toBe(1) // 1, +, [分数] → 分数位于下标 1
  })
})

describe('删除与拆结构', () => {
  it('空分数按 Backspace 拆掉，另一槽内容接回外层', () => {
    let s = stateOf(emptyDoc())
    s = insertStructure(s, 'fraction')
    s = insertText(s, 'a') // 分子 a，分母空
    s = moveDown(s)
    s = backspace(s) // 分母开头按退格：拆分数，a 回到外层
    expect(s.doc.children.length).toBe(1)
    expect(s.doc.children[0]).toMatchObject({ kind: 'text', value: 'a' })
    expect(s.cursor.path).toEqual([])
  })

  it('空指数删掉但底数留住', () => {
    let s = stateOf(emptyDoc())
    s = insertText(s, 'x')
    s = insertStructure(s, 'power')
    // 指数为空，退格拆乘方
    s = backspace(s)
    expect(s.doc.children.length).toBe(1)
    expect(s.doc.children[0]).toMatchObject({ kind: 'text', value: 'x' })
  })

  it('Delete 向前删字符与结构进槽', () => {
    let s = stateOf(emptyDoc())
    s = type(s, 'ab')
    s = { ...s, cursor: { path: [], index: 0 } }
    s = forwardDelete(s)
    expect(serialize(s.doc)).toBe('b')
  })

  it('非空槽开头退格只移出不拆，再退才处理结构', () => {
    let s = stateOf(emptyDoc())
    s = insertStructure(s, 'fraction')
    s = insertText(s, 'a')
    s = moveDown(s)
    s = insertText(s, 'b')
    s = { ...s, cursor: { path: s.cursor.path, index: 0 } }
    const moved = backspace(s)
    expect(moved.cursor.path).toEqual([])
    // 结构还在
    expect(moved.doc.children[0].kind).toBe('fraction')
  })
})

describe('选区包裹', () => {
  it('同层一段式子包成分数，选中内容进分子', () => {
    // 直接构造 [乘方, 文本块] 两个节点的 row
    const doc0 = row([
      power(row([text('x')]), row([text('2')])),
      text('+1'),
    ])
    let s: EditorState = {
      doc: doc0,
      cursor: { path: [], index: 2 },
      selection: {
        anchor: { path: [], index: 0 },
        focus: { path: [], index: 2 },
      },
    }
    s = wrapSelection(s, 'fraction')
    expect(s.doc.children[0].kind).toBe('fraction')
    if (s.doc.children[0].kind === 'fraction') {
      expect(s.doc.children[0].numerator.children.length).toBe(2)
    }
    expect(s.cursor.path).toEqual([0, 'denominator'])
  })

  it('选区包括号', () => {
    let s = stateOf(emptyDoc())
    s = type(s, 'a+b')
    s = {
      ...s,
      cursor: { path: [], index: 3 },
      selection: {
        anchor: { path: [], index: 0 },
        focus: { path: [], index: 3 },
      },
    }
    s = wrapSelection(s, 'paren')
    expect(s.doc.children[0].kind).toBe('paren')
    expect(serialize(s.doc)).toBe('(a+b)')
  })
})

describe('上下方向键在三层结构间移动', () => {
  it('分子↔分母、底数↔指数、再回外层', () => {
    // (x^2 + 1) / (a/b)
    let s = stateOf(
      row([
        fraction(
          row([power(row([text('x')]), row([text('2')])), text('+1')]),
          row([fraction(row([text('a')]), row([text('b')]))]),
        ),
      ]),
    )
    // 光标放进指数
    const cExp: Cursor = { path: [0, 'numerator', 0, 'exponent'], index: 1 }
    s = { ...s, cursor: cExp }
    // 上（指数→底数）
    s = moveUp(s)
    expect(s.cursor.path).toEqual([0, 'numerator', 0, 'base'])
    // 下回去
    s = moveDown(s)
    expect(s.cursor.path).toEqual([0, 'numerator', 0, 'exponent'])
    // 从指数再向上出结构 → 外层分数节点左侧
    s = moveUp(s)
    s = moveUp(s)
    expect(s.cursor.path).toEqual([0, 'numerator'])
  })
})
