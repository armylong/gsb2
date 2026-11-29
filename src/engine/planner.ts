/**
 * 版式规划器: 把「文档 + 阅读规则 + 窗口条件」变成每个版块的可解释结果。
 *
 * 纯函数、无 DOM 依赖, 因此可以被单元测试覆盖; 浏览器里的实测数据
 * 只用于校正折行与溢出, 不改变规则解释。
 */

import type {
  Block,
  BlockMeasurement,
  ButtonBlock,
  EmailDoc,
  FallbackUse,
  HeroBlock,
  InviteCardBlock,
  LayoutPlan,
  NoteBlock,
  Placement,
  PlannedBlock,
  ReadingEnv,
  ReadingRules,
  ThemeDef,
} from './types'
import { isTransparentColor, textColorOn } from './color'
import { measureText } from './text'
import {
  ALT_FONT_RATIO,
  ALT_PADDING,
  BLOCK_GAP,
  BLOCK_PADDING,
  BODY_LINE_HEIGHT,
  BUTTON_FONT_RATIO,
  BUTTON_LINE_HEIGHT,
  BUTTON_PAD_X,
  BUTTON_PAD_Y,
  COLUMN_GAP,
  CONTENT_PADDING_X,
  CONTENT_PADDING_Y,
  DISPLAY_PADDING_X,
  EYEBROW_FONT_RATIO,
  IMAGE_GAP,
  META_FONT_RATIO,
  MIN_BODY_FONT_PX,
  NARROW_WIDTH_PX,
  TITLE_FONT_RATIO,
  TITLE_LINE_HEIGHT,
  displayImageHeight,
} from './layoutConstants'

export interface PlanInput {
  doc: EmailDoc
  env: ReadingEnv
  theme: ThemeDef
  /** 修改稿版本号; 原稿为 0。参与签名, 用来让旧测量失效。 */
  revision: number
  /** 预览里被用户临时遮罩的版块 (不是规则的一部分)。 */
  hiddenBlockIds?: ReadonlySet<string>
}

export interface BaseFontResolution {
  fontPx: number
  source: 'window' | 'outer'
  /** 是否被最低字号规则抬高。 */
  clamped: boolean
  outerFontPx: number
}

export function resolveBaseFont(doc: EmailDoc, env: ReadingEnv): BaseFontResolution {
  const rules = env.rules
  let fontPx = env.baseFontSizePx
  let source: 'window' | 'outer' = 'window'
  if (rules.trustOuterFontSize && doc.outerFontSizePx > 0) {
    fontPx = doc.outerFontSizePx
    source = 'outer'
  }
  let clamped = false
  if (rules.narrowMinFontScale && env.bodyWidthPx < NARROW_WIDTH_PX) {
    const raised = Math.max(fontPx, MIN_BODY_FONT_PX)
    clamped = raised !== fontPx
    fontPx = raised
  }
  return { fontPx, source, clamped, outerFontPx: doc.outerFontSizePx }
}

/**
 * 版块自身的字号: 声明为"跟随外层"的版块, 在不认外层字号时会退回
 * 窗口字号, 这就是界面里说的"字号后备"。
 */
export function resolveBlockFont(
  block: Block,
  doc: EmailDoc,
  env: ReadingEnv,
  base: BaseFontResolution,
): { fontPx: number; fallback: FallbackUse | null } {
  if (block.inheritsOuterStyle) {
    // 跟随外层的块: 不认外层字号时改用窗口字号, 记为一次字号后备。
    if (
      !env.rules.trustOuterFontSize &&
      doc.outerFontSizePx > 0 &&
      doc.outerFontSizePx !== base.fontPx &&
      !base.clamped
    ) {
      return {
        fontPx: base.fontPx,
        fallback: {
          kind: 'font-size',
          detail: `不认外层 ${doc.outerFontSizePx}px 字号, 改用窗口 ${base.fontPx}px`,
        },
      }
    }
    return { fontPx: base.fontPx, fallback: null }
  }
  // 显式设定字号的块 (如页脚/按钮): 不随外层字号走, 没有"后备"一说。
  return { fontPx: env.baseFontSizePx, fallback: null }
}

export function resolveBackground(
  block: Block,
  doc: EmailDoc,
  rules: ReadingRules,
): { background: string; fallback: FallbackUse | null } {
  const inline = 'inlineBackground' in block ? block.inlineBackground.trim() : ''
  const hasInline = inline.length > 0
  switch (rules.backgroundSource) {
    case 'inline-first': {
      if (hasInline) return { background: inline, fallback: null }
      return {
        background: doc.outerBackground,
        fallback: {
          kind: 'background',
          detail: '没有行内底色, 落到外层背景色',
        },
      }
    }
    case 'inline-only': {
      if (hasInline) return { background: inline, fallback: null }
      return {
        background: 'transparent',
        fallback: {
          kind: 'background',
          detail: '只读行内底色, 该块没有行内底色, 按透明处理',
        },
      }
    }
    case 'outer-only': {
      const fallback: FallbackUse | null = hasInline
        ? { kind: 'background', detail: '忽略了该块的行内底色, 使用外层背景色' }
        : null
      return { background: doc.outerBackground, fallback }
    }
  }
}

function resolveImage(
  block: Block,
  rules: ReadingRules,
): { mode: PlannedBlock['imageMode']; fallback: FallbackUse | null } {
  const hasImage =
    (block.kind === 'note' || block.kind === 'invite-card' || block.kind === 'hero') &&
    block.image !== null
  if (!hasImage) return { mode: 'omitted', fallback: null }
  if (rules.images === 'show') return { mode: 'shown', fallback: null }
  const alt = 'imageAlt' in block ? block.imageAlt.trim() : ''
  if (rules.showImageAltWhenHidden && alt.length > 0) {
    return {
      mode: 'alt',
      fallback: {
        kind: 'alt-text',
        detail: '图片被主动关闭, 用替代文案占位',
      },
    }
  }
  return {
    mode: 'omitted',
    fallback: {
      kind: 'image-omitted',
      detail: rules.showImageAltWhenHidden
        ? '图片被主动关闭, 且没有替代文案'
        : '图片被主动关闭, 且规则选择不展示替代文案',
    },
  }
}

/**
 * 透明块露出的是邮件外层背景, 文字对比度要按外层色算,
 * 不能按主题色算, 否则深色主题下会出现"浅字浅底"。
 */
function blockTextColor(background: string, theme: ThemeDef): string {
  const visible = isTransparentColor(background) ? theme.bodyBackground : background
  return textColorOn(visible, theme.bodyText)
}

interface Geometry {
  heightPx: number
  altLines?: number
  altOverflowPx?: number
  buttonLabelLines?: number
  imageMode: PlannedBlock['imageMode']
  fallbacks: FallbackUse[]
  buttonWidthPx?: number
  background: string
  textColor: string
  /** 仅 hero 在彻底无内容时才会给出。 */
  hiddenReason?: string | null
}

function textGeometry(args: {
  block: NoteBlock | InviteCardBlock
  widthPx: number
  fontPx: number
  rules: ReadingRules
  theme: ThemeDef
  doc: EmailDoc
}): Geometry {
  const { block, widthPx, fontPx, rules, theme, doc } = args
  const fallbacks: FallbackUse[] = []
  const bg = resolveBackground(block, doc, rules)
  if (bg.fallback) fallbacks.push(bg.fallback)
  const image = resolveImage(block, rules)
  if (image.fallback) fallbacks.push(image.fallback)

  const innerWidth = Math.max(40, widthPx - BLOCK_PADDING * 2)
  const eyebrowFont = fontPx * EYEBROW_FONT_RATIO
  const titleFont = fontPx * TITLE_FONT_RATIO
  const altFont = fontPx * ALT_FONT_RATIO

  const eyebrowText = block.kind === 'note' ? block.eyebrow : ''
  const eyebrow = measureText(eyebrowText, { maxWidthPx: innerWidth, fontPx: eyebrowFont })
  const title = measureText(block.title, { maxWidthPx: innerWidth, fontPx: titleFont })
  const body = measureText(block.body, { maxWidthPx: innerWidth, fontPx })

  let imageHeight = 0
  let altLines: number | undefined
  let altOverflowPx: number | undefined
  if (image.mode === 'shown' && block.image) {
    imageHeight = displayImageHeight(block.image, innerWidth)
  } else if (image.mode === 'alt') {
    const alt = measureText(block.imageAlt, {
      maxWidthPx: Math.max(20, innerWidth - ALT_PADDING * 2),
      fontPx: altFont,
    })
    altLines = alt.lines
    altOverflowPx = alt.overflowPx
    imageHeight = alt.lines * altFont * 1.45 + ALT_PADDING * 2
  }

  let height = BLOCK_PADDING * 2
  if (eyebrow.lines > 0) {
    height += eyebrow.lines * eyebrowFont * 1.35 + 4
  }
  height += title.lines * titleFont * TITLE_LINE_HEIGHT
  height += 6
  height += body.lines * fontPx * BODY_LINE_HEIGHT
  if (imageHeight > 0) height += IMAGE_GAP + imageHeight

  return {
    heightPx: Math.round(height),
    altLines,
    altOverflowPx,
    imageMode: image.mode,
    fallbacks,
    background: bg.background,
    textColor: blockTextColor(bg.background, theme),
  }
}

function headerGeometry(args: {
  block: Extract<Block, { kind: 'header' }>
  fontPx: number
  theme: ThemeDef
  doc: EmailDoc
  rules: ReadingRules
  widthPx: number
}): Geometry {
  const { block, fontPx, theme, doc, rules, widthPx } = args
  const fallbacks: FallbackUse[] = []
  const bg = resolveBackground(block, doc, rules)
  if (bg.fallback) fallbacks.push(bg.fallback)
  const innerWidth = Math.max(40, widthPx - DISPLAY_PADDING_X * 2)
  const metaFont = fontPx * META_FONT_RATIO
  const sender = measureText(block.sender, { maxWidthPx: innerWidth, fontPx })
  const meta = measureText(block.meta, { maxWidthPx: innerWidth, fontPx: metaFont })
  const height =
    DISPLAY_PADDING_X * 2 + sender.lines * fontPx * 1.35 + 4 + meta.lines * metaFont * 1.35
  return {
    heightPx: Math.round(height),
    imageMode: 'omitted',
    fallbacks,
    background: bg.background,
    textColor: blockTextColor(bg.background, theme),
  }
}

function heroGeometry(args: {
  block: HeroBlock
  fontPx: number
  theme: ThemeDef
  doc: EmailDoc
  rules: ReadingRules
  widthPx: number
}): Geometry {
  const { block, fontPx, theme, doc, rules, widthPx } = args
  const fallbacks: FallbackUse[] = []
  const bg = resolveBackground(block, doc, rules)
  if (bg.fallback) fallbacks.push(bg.fallback)
  const image = resolveImage(block, rules)
  if (image.fallback) fallbacks.push(image.fallback)
  const altFont = fontPx * ALT_FONT_RATIO
  const captionFont = fontPx * META_FONT_RATIO
  const caption = measureText(block.caption, {
    maxWidthPx: Math.max(40, widthPx - DISPLAY_PADDING_X * 2),
    fontPx: captionFont,
  })

  if (image.mode === 'shown') {
    const imageHeight = displayImageHeight(block.image, widthPx)
    return {
      heightPx: Math.round(imageHeight + IMAGE_GAP + caption.lines * captionFont * 1.35),
      imageMode: 'shown',
      fallbacks,
      background: bg.background,
      textColor: blockTextColor(bg.background, theme),
    }
  }
  if (image.mode === 'alt') {
    const alt = measureText(block.imageAlt, {
      maxWidthPx: Math.max(20, widthPx - ALT_PADDING * 2),
      fontPx: altFont,
    })
    const height =
      alt.lines * altFont * 1.45 +
      ALT_PADDING * 2 +
      IMAGE_GAP +
      caption.lines * captionFont * 1.35
    return {
      heightPx: Math.round(height),
      altLines: alt.lines,
      altOverflowPx: alt.overflowPx,
      imageMode: 'alt',
      fallbacks,
      background: bg.background,
      textColor: blockTextColor(bg.background, theme),
    }
  }
  return {
    heightPx: 0,
    imageMode: 'omitted',
    fallbacks,
    background: bg.background,
    textColor: blockTextColor(bg.background, theme),
    hiddenReason:
      block.imageAlt.trim().length > 0
        ? '图片被主动关闭, 且当前规则不展示替代文案, 整块没有可读内容'
        : '图片被主动关闭, 且没有替代文案, 整块没有可读内容',
  }
}

function buttonGeometry(args: {
  block: ButtonBlock
  fontPx: number
  doc: EmailDoc
  rules: ReadingRules
  widthPx: number
}): Geometry {
  const { block, fontPx, doc, rules, widthPx } = args
  const fallbacks: FallbackUse[] = []
  const bg = resolveBackground(block, doc, rules)
  if (bg.fallback) fallbacks.push(bg.fallback)
  const font = fontPx * BUTTON_FONT_RATIO
  const naturalText = measureText(block.label, {
    maxWidthPx: Number.MAX_SAFE_INTEGER,
    fontPx: font,
  })
  const naturalWidth = Math.ceil(naturalText.widthPx + BUTTON_PAD_X * 2)
  // 按钮能用的宽度是版块内宽 (正文宽减去版块内边距), 不是正文宽。
  const available = Math.max(40, widthPx - BLOCK_PADDING * 2)
  const width = Math.min(available, Math.max(block.minWidthPx, naturalWidth))
  const label = measureText(block.label, {
    maxWidthPx: Math.max(20, width - BUTTON_PAD_X * 2),
    fontPx: font,
  })
  const height = BUTTON_PAD_Y * 2 + label.lines * font * BUTTON_LINE_HEIGHT
  return {
    heightPx: Math.round(height),
    buttonLabelLines: label.lines,
    buttonWidthPx: Math.round(width),
    imageMode: 'omitted',
    fallbacks,
    background: bg.background,
    textColor: block.textColor,
  }
}

function footerGeometry(args: {
  block: Extract<Block, { kind: 'footer' }>
  fontPx: number
  theme: ThemeDef
  doc: EmailDoc
  rules: ReadingRules
  widthPx: number
}): Geometry {
  const { block, fontPx, theme, doc, rules, widthPx } = args
  const fallbacks: FallbackUse[] = []
  const bg = resolveBackground(block, doc, rules)
  if (bg.fallback) fallbacks.push(bg.fallback)
  const font = fontPx * 0.8
  const innerWidth = Math.max(40, widthPx - DISPLAY_PADDING_X * 2)
  let lines = 0
  for (const line of block.lines) {
    lines += measureText(line, { maxWidthPx: innerWidth, fontPx: font }).lines
  }
  const height =
    DISPLAY_PADDING_X * 2 + lines * font * 1.4 + Math.max(0, block.lines.length - 1) * 4
  return {
    heightPx: Math.round(height),
    imageMode: 'omitted',
    fallbacks,
    background: bg.background,
    textColor: blockTextColor(bg.background, theme),
  }
}

function geometryForBlock(args: {
  block: Block
  widthPx: number
  fontPx: number
  theme: ThemeDef
  doc: EmailDoc
  rules: ReadingRules
}): Geometry {
  switch (args.block.kind) {
    case 'header':
      return headerGeometry({ ...args, block: args.block })
    case 'note':
    case 'invite-card':
      return textGeometry({ ...args, block: args.block })
    case 'hero':
      return heroGeometry({ ...args, block: args.block })
    case 'button':
      return buttonGeometry({ ...args, block: args.block })
    case 'footer':
      return footerGeometry({ ...args, block: args.block })
  }
}

/**
 * 生成签名。任何会改变排版结果的输入都参与签名, 测量缓存据此失效;
 * 换主题也会换签名, 避免把上一套环境的位置当成新环境的结果。
 */
export function buildSignature(input: {
  docId: string
  revision: number
  env: ReadingEnv
  hiddenBlockIds?: ReadonlySet<string>
}): string {
  const { docId, revision, env, hiddenBlockIds } = input
  const rules = env.rules
  const ruleBits = [
    rules.trustOuterFontSize ? 1 : 0,
    rules.backgroundSource,
    rules.images,
    rules.stackColumnsOnNarrow ? 1 : 0,
    rules.narrowMinFontScale ? 1 : 0,
    rules.showImageAltWhenHidden ? 1 : 0,
  ].join(',')
  const hidden = hiddenBlockIds ? [...hiddenBlockIds].sort().join('+') : ''
  return [
    docId,
    `r${revision}`,
    env.id,
    `w${env.bodyWidthPx}`,
    `f${env.baseFontSizePx}`,
    env.theme,
    ruleBits,
    hidden ? `h:${hidden}` : 'h:-',
  ].join('|')
}

export function planLayout(input: PlanInput): LayoutPlan {
  const { doc, env, theme, revision } = input
  const rules = env.rules
  const hidden = input.hiddenBlockIds ?? new Set<string>()
  const contentWidth = Math.max(80, env.bodyWidthPx - CONTENT_PADDING_X * 2)
  const base = resolveBaseFont(doc, env)

  const planned: PlannedBlock[] = []
  let y = CONTENT_PADDING_Y
  let columnOverflowPx = 0

  const build = (
    block: Block,
    options: {
      x: number
      top: number
      width: number
      placement: Placement
      layoutHint: PlannedBlock['layoutHint']
      ghostOnly?: boolean
    },
  ): PlannedBlock => {
    const font = resolveBlockFont(block, doc, env, base)
    const geo = geometryForBlock({
      block,
      widthPx: options.width,
      fontPx: font.fontPx,
      theme,
      doc,
      rules,
    })
    const fallbacks = [...geo.fallbacks]
    if (font.fallback) fallbacks.push(font.fallback)
    if (base.clamped && block.inheritsOuterStyle) {
      fallbacks.push({
        kind: 'font-size',
        detail: `窄栏最低字号把正文抬到 ${base.fontPx}px`,
      })
    }
    let hiddenReason: string | null = null
    if (hidden.has(block.id)) hiddenReason = '预览中临时遮罩'
    else if (geo.hiddenReason) hiddenReason = geo.hiddenReason
    const visible = hiddenReason === null
    const placement: Placement = visible
      ? options.placement
      : { status: 'hidden', reason: hiddenReason ?? '未展示' }
    const estimated: BlockMeasurement = {
      blockId: block.id,
      yPx: options.top,
      heightPx: geo.heightPx,
    }
    if (geo.altLines !== undefined) estimated.altLines = geo.altLines
    if (geo.altOverflowPx !== undefined) estimated.altOverflowPx = geo.altOverflowPx
    if (geo.buttonLabelLines !== undefined) {
      estimated.buttonLabelLines = geo.buttonLabelLines
    }
    return {
      block,
      visible,
      hiddenReason,
      placement,
      layoutHint: options.layoutHint,
      xPx: options.x,
      topPx: options.top,
      widthPx: options.width,
      heightPx: geo.heightPx,
      baseFontPx: font.fontPx,
      background: geo.background,
      textColor: geo.textColor,
      imageMode: geo.imageMode,
      imageAlt: 'imageAlt' in block ? block.imageAlt : '',
      buttonWidthPx: geo.buttonWidthPx,
      fallbacks,
      estimated,
    }
  }

  const geom = (block: Block, width: number) =>
    geometryForBlock({
      block,
      widthPx: width,
      fontPx: resolveBlockFont(block, doc, env, base).fontPx,
      theme,
      doc,
      rules,
    })

  let index = 0
  while (index < doc.blocks.length) {
    const block = doc.blocks[index]
    if (!block) break

    // 双栏: 相邻两块 invite-card 组成一行。任意一栏不可见时, 另一栏
    // 回落到整行排版, 避免留下半行空白。
    const next = doc.blocks[index + 1]
    const pairCandidate =
      block.kind === 'invite-card' &&
      next?.kind === 'invite-card' &&
      next.column !== block.column
    const soloWidth = (card: InviteCardBlock) =>
      Math.min(card.fixedWidthPx, contentWidth)
    const cardVisible = (card: Block): boolean =>
      card.kind === 'invite-card' &&
      !hidden.has(card.id) &&
      !geom(card, card.fixedWidthPx).hiddenReason

    if (pairCandidate && next && cardVisible(block) && cardVisible(next)) {
      // 到这里 block / next 一定是 invite-card, 收窄类型以便读取固定栏宽。
      const left = block as InviteCardBlock
      const right = next as InviteCardBlock
      const rowWidth = left.fixedWidthPx + COLUMN_GAP + right.fixedWidthPx
      const fits = rowWidth <= contentWidth
      if (fits || !rules.stackColumnsOnNarrow) {
        if (!fits) columnOverflowPx = Math.max(columnOverflowPx, rowWidth - contentWidth)
        const leftHeight = geom(left, left.fixedWidthPx).heightPx
        const rightHeight = geom(right, right.fixedWidthPx).heightPx
        const rowHeight = Math.max(leftHeight, rightHeight)
        planned.push(
          build(left, {
            x: CONTENT_PADDING_X,
            top: y,
            width: left.fixedWidthPx,
            placement: { status: 'rendered', y, height: leftHeight },
            layoutHint: 'side-by-side',
          }),
          build(right, {
            x: CONTENT_PADDING_X + left.fixedWidthPx + COLUMN_GAP,
            top: y,
            width: right.fixedWidthPx,
            placement: { status: 'rendered', y, height: rightHeight },
            layoutHint: 'side-by-side',
          }),
        )
        y += rowHeight + BLOCK_GAP
        index += 2
        continue
      }

      // 堆叠: 第二栏落到第一栏下面, 并收窄到可用宽度。
      const leftWidth = soloWidth(left)
      const leftHeight = geom(left, leftWidth).heightPx
      planned.push(
        build(left, {
          x: CONTENT_PADDING_X,
          top: y,
          width: leftWidth,
          placement: { status: 'rendered', y, height: leftHeight },
          layoutHint: 'flow',
        }),
      )
      y += leftHeight + BLOCK_GAP
      const rightWidth = soloWidth(right)
      const rightHeight = geom(right, rightWidth).heightPx
      planned.push(
        build(right, {
          x: CONTENT_PADDING_X,
          top: y,
          width: rightWidth,
          placement: {
            status: 'pushed',
            y,
            height: rightHeight,
            reason: '窄栏放不下双栏, 第二栏下移到第一栏下面',
          },
          layoutHint: 'stacked-second',
        }),
      )
      y += rightHeight + BLOCK_GAP
      index += 2
      continue
    }

    const width =
      block.kind === 'invite-card' ? Math.min(block.fixedWidthPx, contentWidth) : contentWidth
    const height = geom(block, width).heightPx
    const item = build(block, {
      x: CONTENT_PADDING_X,
      top: y,
      width,
      placement: { status: 'rendered', y, height },
      layoutHint: 'flow',
    })
    planned.push(item)
    // 未展示的块不占位: 后面的块会接替它的位置。
    if (item.visible) y += height + BLOCK_GAP
    index += 1
  }

  const totalHeightPx = Math.max(0, y - BLOCK_GAP + CONTENT_PADDING_Y)
  const signature = buildSignature({ docId: doc.id, revision, env, hiddenBlockIds: hidden })

  return {
    signature,
    docId: doc.id,
    outerBackground: doc.outerBackground,
    bodyBackground: theme.bodyBackground,
    windowId: env.id,
    revision,
    env,
    bodyWidthPx: env.bodyWidthPx,
    contentWidthPx: contentWidth,
    baseFontPx: base.fontPx,
    blocks: planned,
    columnOverflowPx: Math.round(columnOverflowPx * 100) / 100,
    totalHeightPx: Math.round(totalHeightPx),
  }
}
