import {
  forwardRef,
  Fragment,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type CompositionEvent as ReactCompositionEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import type { CatalogIndex } from '../data/teachingAids'
import type { Suggestion, SuggestionProvider } from '../lib/mockSuggestions'
import {
  insertAtPosition,
  parsePasteText,
  planImport,
  resolveWord,
  uid,
  type ImportReport as ImportReportData,
  type TagItem,
} from '../lib/tagCore'
import { ImportReport } from './ImportReport'
import { SuggestionPanel, type SuggestionState } from './SuggestionPanel'
import { CloseIcon, LocateIcon, PasteIcon } from './icons'

export interface AliasTagInputProps {
  /** 页面内唯一标识，用于锚点 / 测试定位 */
  fieldId: string
  /** 字段标题 */
  label: string
  /** 标题下方说明 */
  description?: string
  placeholder?: string
  /** 该框的起始标签（重置时恢复成它的拷贝） */
  initialTags: TagItem[]
  /** 建议数据源（两套慢回复之一） */
  provider: SuggestionProvider
  /** 同义名检索索引 */
  catalogIndex: CatalogIndex
  /** 「模拟粘入」按钮使用的示例文本 */
  pasteSample?: string
  /** 窄侧栏模式 */
  compact?: boolean
  /** 底部键盘操作提示，可覆盖 */
  hint?: string
  /** 标签变化回调（演示页用来生成提交预览） */
  onTagsChange?: (tags: TagItem[]) => void
}

export interface TagInputHandle {
  /** 回到该框起始状态：标签、草稿、建议、明细、插入位置、编辑态全部重置，并作废在途请求 */
  reset: () => void
  focus: () => void
  getTags: () => TagItem[]
}

interface Notice {
  id: string
  tone: 'info' | 'success' | 'warn'
  text: string
  tagId?: string
  actionLabel?: string
}

type NoticeInput = Omit<Notice, 'id'> & { ttl?: number }

const DEFAULT_HINT =
  '回车 / 空格 把词做成标签；空输入时按 ← 走到标签，← → 按阅读顺序移动；标签上可点 ＋ 插到前面、点文字编辑'

export const AliasTagInput = forwardRef<TagInputHandle, AliasTagInputProps>(function AliasTagInput(
  props,
  ref,
) {
  const {
    fieldId,
    label,
    description,
    placeholder = '输入常用名或自造短名，回车添加',
    initialTags,
    provider,
    catalogIndex,
    pasteSample,
    compact = false,
    hint = DEFAULT_HINT,
    onTagsChange,
  } = props

  const inputId = useId()
  const listboxId = `${inputId}-listbox`
  const statusId = `${inputId}-status`

  const [tags, setTags] = useState<TagItem[]>(() => initialTags.map((t) => ({ ...t })))
  const [draft, setDraft] = useState('')
  const [sug, setSug] = useState<SuggestionState>({ status: 'idle' })
  const [panelOpen, setPanelOpen] = useState(false)
  const [activeSug, setActiveSug] = useState(-1)
  const [insertAt, setInsertAt] = useState<number | null>(null)
  const [activeChipId, setActiveChipId] = useState<string | null>(null)
  const [flashId, setFlashId] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [report, setReport] = useState<ImportReportData | null>(null)
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)

  const inputRef = useRef<HTMLInputElement | null>(null)
  const editorRef = useRef<HTMLDivElement | null>(null)
  const chipRefs = useRef(new Map<string, HTMLLIElement>())
  const tagsRef = useRef(tags)
  tagsRef.current = tags

  const composingRef = useRef(false)
  const skipChangeSearchRef = useRef(false)
  const searchSeqRef = useRef(0)
  const debounceTimerRef = useRef<number | undefined>(undefined)
  const flashTimerRef = useRef<number | undefined>(undefined)
  const noticeTimerRef = useRef<number | undefined>(undefined)
  const editCancelRef = useRef(false)
  const initialTagsRef = useRef(initialTags)
  initialTagsRef.current = initialTags

  // 标签变化通知外层（提交预览用）
  useEffect(() => {
    onTagsChange?.(tags)
  }, [tags, onTagsChange])

  // 卸载时清理定时器
  useEffect(() => {
    return () => {
      window.clearTimeout(debounceTimerRef.current)
      window.clearTimeout(flashTimerRef.current)
      window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

  // 点击组件外部时收起建议面板
  useEffect(() => {
    const onDocPointerDown = (event: PointerEvent) => {
      if (editorRef.current && !editorRef.current.contains(event.target as Node)) {
        setPanelOpen(false)
        setActiveSug(-1)
      }
    }
    document.addEventListener('pointerdown', onDocPointerDown)
    return () => document.removeEventListener('pointerdown', onDocPointerDown)
  }, [])

  const pushNotice = useCallback((input: NoticeInput) => {
    const { ttl, ...notice } = input
    window.clearTimeout(noticeTimerRef.current)
    setNotice({ ...notice, id: uid('notice') })
    if (ttl && ttl > 0) {
      noticeTimerRef.current = window.setTimeout(() => setNotice(null), ttl)
    }
  }, [])

  const clearSuggestions = useCallback(() => {
    window.clearTimeout(debounceTimerRef.current)
    searchSeqRef.current += 1
    setSug({ status: 'idle' })
    setPanelOpen(false)
    setActiveSug(-1)
  }, [])

  /** 发起一次建议请求；序号过期 / 被重置作废的响应一律丢弃 */
  const runSearch = useCallback(
    (query: string) => {
      const seq = ++searchSeqRef.current
      setSug({ status: 'loading', query })
      setPanelOpen(true)
      void provider.search(query).then(
        (items) => {
          if (seq !== searchSeqRef.current) return
          setSug({ status: 'ready', query, items })
          setActiveSug(-1)
        },
        (error: unknown) => {
          if (seq !== searchSeqRef.current) return
          setSug({
            status: 'error',
            query,
            message: error instanceof Error ? error.message : '建议加载失败，请稍后重试',
          })
        },
      )
    },
    [provider],
  )

  const scheduleSearch = useCallback(
    (value: string) => {
      window.clearTimeout(debounceTimerRef.current)
      if (value.trim() === '') {
        searchSeqRef.current += 1
        setSug({ status: 'idle' })
        setPanelOpen(false)
        setActiveSug(-1)
        return
      }
      debounceTimerRef.current = window.setTimeout(() => runSearch(value), 180)
    },
    [runSearch],
  )

  // 首次挂载主动拉一组建议（空词 = 常用推荐），打开演示页就能看到慢回复的加载与结果
  useEffect(() => {
    const timer = window.setTimeout(() => runSearch(''), 250)
    return () => window.clearTimeout(timer)
  }, [runSearch])

  /** 高亮 + 滚动到某枚标签（不抢焦点） */
  const flashTag = useCallback((tagId: string) => {
    setFlashId(tagId)
    window.clearTimeout(flashTimerRef.current)
    flashTimerRef.current = window.setTimeout(() => setFlashId(null), 2000)
    requestAnimationFrame(() => {
      chipRefs.current.get(tagId)?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
    })
  }, [])

  /** 高亮 + 滚动到某枚标签，并把键盘焦点交给它（用于重复定位 / 删除后落点） */
  const locateTag = useCallback(
    (tagId: string) => {
      flashTag(tagId)
      setActiveChipId(tagId)
      requestAnimationFrame(() => chipRefs.current.get(tagId)?.focus())
    },
    [flashTag],
  )

  const focusChip = useCallback((tagId: string) => {
    setActiveChipId(tagId)
    requestAnimationFrame(() => chipRefs.current.get(tagId)?.focus())
  }, [])

  /** 把一个词走完整解析流程并加入；返回是否真的新增了标签 */
  const applyWord = useCallback(
    (raw: string, origin: TagItem['origin']): boolean => {
      const result = resolveWord(raw, tagsRef.current, catalogIndex)
      if (result.status === 'empty') {
        pushNotice({ tone: 'warn', text: '没有可加入的文字：请输入一个词，或粘贴多个词。' })
        return false
      }
      if (result.status === 'duplicate') {
        pushNotice({
          tone: 'warn',
          text: result.message,
          tagId: result.existing.id,
          actionLabel: '定位这枚标签',
        })
        locateTag(result.existing.id)
        setDraft('')
        clearSuggestions()
        return false
      }
      const tag: TagItem = {
        id: uid('tag'),
        label: result.label,
        canonicalId: result.canonicalId,
        canonicalName: result.canonicalName,
        linked: result.linked,
        origin,
      }
      const at = insertAt
      setTags((prev) => insertAtPosition(prev, [tag], at))
      if (at !== null) setInsertAt(at + 1)
      setDraft('')
      clearSuggestions()
      pushNotice(
        result.canonicalId
          ? {
              tone: 'success',
              text: `已加入「${tag.label}」，并归并到内置教具「${result.canonicalName}」。`,
              ttl: 2800,
            }
          : { tone: 'success', text: `已把自造短名「${tag.label}」做成标签。`, ttl: 2800 },
      )
      inputRef.current?.focus()
      return true
    },
    [catalogIndex, clearSuggestions, insertAt, locateTag, pushNotice],
  )

  const commitDraft = useCallback(() => {
    void applyWord(draft, 'typed')
  }, [applyWord, draft])

  const selectSuggestion = useCallback(
    (suggestion: Suggestion) => {
      void applyWord(suggestion.label, 'suggestion')
    },
    [applyWord],
  )

  /** 批量粘贴 / 示例导入：只加入能用的，产出明细 */
  const importText = useCallback(
    (text: string, sourceLabel: string) => {
      const tokens = parsePasteText(text)
      const plan = planImport(tokens, tagsRef.current, catalogIndex)
      setReport({
        id: uid('report'),
        createdAt: Date.now(),
        sourceLabel,
        total: plan.total,
        addedLabels: plan.added.map((t) => t.label),
        addedIds: plan.added.map((t) => t.id),
        issues: plan.issues,
      })
      if (plan.added.length > 0) {
        const at = insertAt
        setTags((prev) => insertAtPosition(prev, plan.added, at))
        if (at !== null) setInsertAt(at + plan.added.length)
        pushNotice(
          plan.issues.length > 0
            ? {
                tone: 'warn',
                text: `解析 ${plan.total} 段：加入 ${plan.added.length} 枚，跳过 ${plan.issues.length} 条（重名 / 空项），明细在下方。`,
                ttl: 6000,
              }
            : { tone: 'success', text: `粘贴的 ${plan.total} 个词全部加入。`, ttl: 3200 },
        )
      } else {
        pushNotice({
          tone: 'warn',
          text: `粘贴的 ${plan.total} 段都没能加入，原因见下方明细（重名 / 空项）。`,
          ttl: 6000,
        })
      }
      clearSuggestions()
      inputRef.current?.focus()
    },
    [catalogIndex, clearSuggestions, insertAt, pushNotice],
  )

  const removeTag = useCallback(
    (id: string, focusAfter: 'input' | 'chip' = 'chip') => {
      const index = tagsRef.current.findIndex((t) => t.id === id)
      const tag = tagsRef.current[index]
      if (!tag) return
      if (tag.locked) {
        pushNotice({ tone: 'warn', text: `「${tag.label}」是带锁的固定标签，由教具档案 / 表单带入，不能移除。` })
        locateTag(id)
        return
      }
      const remaining = tagsRef.current.filter((t) => t.id !== id)
      setTags(remaining)
      if (editing?.id === id) {
        // 正在编辑这枚就被删除：吞掉编辑框卸载时的 blur 提交
        editCancelRef.current = true
        setEditing(null)
      }
      if (focusAfter === 'input') {
        inputRef.current?.focus()
      } else {
        // 删除后焦点落到「同一位置的下一枚」，若删的是末尾则落到前一枚；一枚都不剩则回输入框
        const neighbor = remaining[Math.min(index, remaining.length - 1)]
        if (neighbor) focusChip(neighbor.id)
        else {
          setActiveChipId(null)
          inputRef.current?.focus()
        }
      }
      pushNotice({ tone: 'info', text: `已移除标签「${tag.label}」。`, ttl: 2200 })
    },
    [focusChip, locateTag, pushNotice],
  )

  const startEdit = useCallback((tag: TagItem) => {
    if (tag.locked) {
      pushNotice({ tone: 'warn', text: `「${tag.label}」是固定标签，显示文字由教具档案带入，不能编辑。` })
      locateTag(tag.id)
      return
    }
    editCancelRef.current = false
    setEditing({ id: tag.id, value: tag.label })
  }, [locateTag, pushNotice])

  const cancelEdit = useCallback(() => {
    editCancelRef.current = true
    const id = editing?.id
    setEditing(null)
    // 让焦点回到该标签本体
    if (id) requestAnimationFrame(() => chipRefs.current.get(id)?.focus())
  }, [editing?.id])

  /** 提交某枚标签的显示文字编辑（失焦或回车触发） */
  const commitEdit = () => {
    if (editCancelRef.current) {
      editCancelRef.current = false
      return
    }
    const current = editing
    if (!current) return
    const text = current.value.trim()
    if (!text) {
      pushNotice({ tone: 'warn', text: '标签显示文字不能为空；按 Esc 可放弃编辑。' })
      return // 保持编辑态，方便继续修改
    }
    const others = tagsRef.current.filter((t) => t.id !== current.id)
    const result = resolveWord(text, others, catalogIndex)
    if (result.status === 'empty') {
      pushNotice({ tone: 'warn', text: '标签显示文字不能为空；按 Esc 可放弃编辑。' })
      return
    }
    if (result.status === 'duplicate') {
      pushNotice({
        tone: 'warn',
        text: `这个文字不能用：${result.message}`,
        tagId: result.existing.id,
        actionLabel: '定位冲突标签',
      })
      // 只闪烁 + 滚动到冲突标签，不抢走编辑框焦点，避免触发失焦重复提交
      flashTag(result.existing.id)
      return // 保持编辑态，用户可继续改或 Esc 取消
    }
    setTags((prev) =>
      prev.map((t) =>
        t.id === current.id
          ? {
              ...t,
              label: result.label,
              canonicalId: result.canonicalId,
              canonicalName: result.canonicalName,
              linked: result.linked,
            }
          : t,
      ),
    )
    // 标记本次编辑已提交，吞掉输入框卸载时可能补发的 blur 提交
    editCancelRef.current = true
    setEditing(null)
    pushNotice({ tone: 'success', text: `显示文字已改为「${result.label}」。`, ttl: 2400 })
    setActiveChipId(current.id)
    requestAnimationFrame(() => chipRefs.current.get(current.id)?.focus())
  }

  const beginInsert = useCallback(
    (index: number) => {
      setInsertAt(index)
      setActiveChipId(null)
      pushNotice(
        {
          tone: 'info',
          text: `插入位置已选在第 ${index + 1} 枚标签之前，输入的新词会插到这里；点提示条上的「取消」回到末尾。`,
          ttl: 3600,
        },
      )
      inputRef.current?.focus()
    },
    [pushNotice],
  )

  // 对外命令式 API：清空表单时调用，完整回到起始状态
  useImperativeHandle(
    ref,
    () => ({
      reset() {
        window.clearTimeout(debounceTimerRef.current)
        window.clearTimeout(flashTimerRef.current)
        window.clearTimeout(noticeTimerRef.current)
        searchSeqRef.current += 1
        composingRef.current = false
        skipChangeSearchRef.current = false
        // 吞掉编辑框因卸载可能补发的 blur 提交；下次 startEdit 会复位
        editCancelRef.current = true
        setTags(initialTagsRef.current.map((t) => ({ ...t })))
        setDraft('')
        setSug({ status: 'idle' })
        setPanelOpen(false)
        setActiveSug(-1)
        setInsertAt(null)
        setActiveChipId(null)
        setFlashId(null)
        setNotice(null)
        setReport(null)
        setEditing(null)
      },
      focus() {
        inputRef.current?.focus()
      },
      getTags() {
        return tagsRef.current
      },
    }),
    [],
  )

  // ---------- 输入框事件 ----------

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value
    setDraft(value)
    if (skipChangeSearchRef.current) {
      skipChangeSearchRef.current = false
      return
    }
    if (composingRef.current) return // 中文候选未收起：保留输入，不发起动作
    scheduleSearch(value)
  }

  const handleCompositionStart = () => {
    composingRef.current = true
  }

  const handleCompositionEnd = (event: ReactCompositionEvent<HTMLInputElement>) => {
    composingRef.current = false
    const value = event.currentTarget.value
    setDraft(value)
    // 输入法确认上屏后立即按最终文本检索一次；随后的 change 不再重复调度
    skipChangeSearchRef.current = true
    window.clearTimeout(debounceTimerRef.current)
    runSearch(value)
  }

  const handleFocus = () => {
    // 聚焦即给一组建议（空词时是常用推荐），慢回复也能立刻看到加载态
    if (sug.status === 'idle') runSearch(draft)
    else setPanelOpen(true)
  }

  const handlePaste = (event: ReactClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text/plain')
    if (!text) return
    event.preventDefault()
    importText(text, '剪贴板粘贴')
  }

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // 输入法组词期间（含 keyCode 229 / isComposing）一律不判断空格回车
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composingRef.current) return

    const { key } = event

    if (key === 'Enter') {
      event.preventDefault()
      if (panelOpen && activeSug >= 0 && sug.status === 'ready' && sug.items[activeSug]) {
        selectSuggestion(sug.items[activeSug])
      } else {
        commitDraft()
      }
      return
    }

    if (key === ' ') {
      // 候选已收起：非空文本下空格作为「成词」动作；纯空格不拦截
      if (draft.trim()) {
        event.preventDefault()
        commitDraft()
      }
      return
    }

    if (key === 'Backspace') {
      if (draft === '') {
        event.preventDefault()
        if (tags.length > 0) removeTag(tags[tags.length - 1].id, 'input')
      }
      return
    }

    if (key === 'ArrowLeft') {
      if (draft === '' && event.currentTarget.selectionStart === 0 && tags.length > 0) {
        event.preventDefault()
        focusChip(tags[tags.length - 1].id)
      }
      return
    }

    if (key === 'ArrowDown') {
      event.preventDefault()
      if (sug.status === 'ready' && sug.items.length > 0) {
        setPanelOpen(true)
        setActiveSug((prev) => (prev < 0 ? 0 : (prev + 1) % sug.items.length))
      } else {
        runSearch(draft)
      }
      return
    }

    if (key === 'ArrowUp') {
      if (sug.status === 'ready' && sug.items.length > 0) {
        event.preventDefault()
        setActiveSug((prev) => Math.max(-1, prev - 1))
      }
      return
    }

    if (key === 'Escape') {
      if (panelOpen) {
        setPanelOpen(false)
        setActiveSug(-1)
      } else if (insertAt !== null) {
        setInsertAt(null)
      } else if (draft) {
        setDraft('')
        clearSuggestions()
      }
    }
  }

  // ---------- 标签键盘导航（折行后按阅读顺序） ----------

  const moveChipByKey = (index: number, key: string) => {
    const tag = tags[index]
    if (!tag) return
    if (key === 'ArrowLeft') {
      const target = tags[Math.max(0, index - 1)]
      if (target) focusChip(target.id)
      return
    }
    if (key === 'ArrowRight') {
      const target = tags[Math.min(tags.length - 1, index + 1)]
      if (target) focusChip(target.id)
      return
    }
    if (key === 'Home') {
      if (tags[0]) focusChip(tags[0].id)
      return
    }
    if (key === 'End') {
      const last = tags[tags.length - 1]
      if (last) focusChip(last.id)
      return
    }
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const currentEl = chipRefs.current.get(tag.id)
      if (!currentEl) return
      const curRect = currentEl.getBoundingClientRect()
      const goingUp = key === 'ArrowUp'
      const candidates = tags
        .map((t) => {
          const el = chipRefs.current.get(t.id)
          return el ? { id: t.id, rect: el.getBoundingClientRect() } : null
        })
        .filter((c): c is { id: string; rect: DOMRect } => c !== null)
        .filter((c) => (goingUp ? c.rect.bottom <= curRect.top - 2 : c.rect.top >= curRect.bottom + 2))
      if (candidates.length === 0) {
        const fallback = goingUp ? tags[Math.max(0, index - 1)] : tags[Math.min(tags.length - 1, index + 1)]
        if (fallback) focusChip(fallback.id)
        return
      }
      const curCenterX = curRect.left + curRect.width / 2
      candidates.sort((a, b) => {
        const gapA = goingUp ? curRect.top - a.rect.bottom : a.rect.top - curRect.bottom
        const gapB = goingUp ? curRect.top - b.rect.bottom : b.rect.top - curRect.bottom
        if (Math.abs(gapA - gapB) > 8) return gapA - gapB
        const centerAX = a.rect.left + a.rect.width / 2
        const centerBX = b.rect.left + b.rect.width / 2
        return Math.abs(centerAX - curCenterX) - Math.abs(centerBX - curCenterX)
      })
      focusChip(candidates[0].id)
    }
  }

  const handleChipKeyDown = (event: ReactKeyboardEvent<HTMLLIElement>, tag: TagItem, index: number) => {
    // 只有标签本体聚焦时处理；内部按钮 / 编辑框自己的按键不拦截
    if (event.target !== event.currentTarget) return
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown':
      case 'Home':
      case 'End':
        event.preventDefault()
        moveChipByKey(index, event.key)
        break
      case 'Backspace':
      case 'Delete':
        event.preventDefault()
        removeTag(tag.id, 'chip')
        break
      case 'Enter':
        event.preventDefault()
        startEdit(tag)
        break
      case 'Escape':
        event.preventDefault()
        setActiveChipId(null)
        inputRef.current?.focus()
        break
    }
  }

  const handleEditKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      commitEdit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancelEdit()
    }
  }

  const insertAnchorLabel = insertAt !== null ? tags[insertAt]?.label : undefined

  return (
    <div className={`alias-field${compact ? ' alias-field--compact' : ''}`} data-field={fieldId}>
      <div className="alias-field__head">
        <label className="alias-field__label" htmlFor={inputId}>
          {label}
        </label>
        <div className="alias-field__tools">
          <span className="provider-badge" title={provider.blurb}>
            <span className={`provider-badge__dot${provider.isFailing() ? ' provider-badge__dot--down' : ''}`} />
            {provider.name} · 慢回复
          </span>
          {pasteSample && (
            <button
              type="button"
              className="btn btn--tiny btn--outline"
              onClick={() => importText(pasteSample, '示例文本')}
              title="把一段预设的多词文本（含重名和空项）直接导入"
            >
              <PasteIcon /> 粘入示例词
            </button>
          )}
        </div>
      </div>

      {description && <p className="alias-field__desc">{description}</p>}

      <div className="tag-editor" ref={editorRef}>
        <div
          className="tag-flow"
          role="list"
          aria-label={`${label}，共 ${tags.length} 枚`}
          onClick={(event) => {
            if (event.target === event.currentTarget) inputRef.current?.focus()
          }}
        >
          {tags.map((tag, index) => (
            <Fragment key={tag.id}>
              {insertAt === index && (
                <button
                  type="button"
                  className="insert-marker"
                  aria-label="插入位置标记：新标签将插在这里，点击取消插入位置"
                  title="新标签将插在这里；点击取消"
                  onClick={() => setInsertAt(null)}
                >
                  <span className="insert-marker__line" />
                </button>
              )}

              <li
                ref={(el) => {
                  if (el) chipRefs.current.set(tag.id, el)
                  else chipRefs.current.delete(tag.id)
                }}
                className={[
                  'chip',
                  tag.locked ? 'chip--locked' : tag.linked ? 'chip--linked' : 'chip--manual',
                  flashId === tag.id ? 'is-flash' : '',
                  editing?.id === tag.id ? 'chip--editing' : '',
                  activeChipId === tag.id ? 'is-keyboard-active' : '',
                ].join(' ')}
                role="listitem"
                data-tag-id={tag.id}
                tabIndex={activeChipId === tag.id || (activeChipId === null && index === 0) ? 0 : -1}
                aria-label={`标签 ${tag.label}${tag.locked ? '，固定不可移除' : ''}${
                  tag.canonicalName ? `，对应教具 ${tag.canonicalName}` : ''
                }`}
                onKeyDown={(event) => handleChipKeyDown(event, tag, index)}
              >
                <button
                  type="button"
                  className="chip__insert"
                  aria-label={`在标签「${tag.label}」之前插入新别名`}
                  title={`在「${tag.label}」前面插入`}
                  onClick={() => beginInsert(index)}
                >
                  +
                </button>

                {editing?.id === tag.id ? (
                  <input
                    className="chip__edit-input"
                    value={editing.value}
                    aria-label={`编辑标签「${tag.label}」的显示文字`}
                    maxLength={24}
                    autoFocus
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => setEditing((current) => (current ? { ...current, value: event.target.value } : current))}
                    onKeyDown={handleEditKeyDown}
                    onBlur={commitEdit}
                  />
                ) : tag.locked ? (
                  <span className="chip__label chip__label--locked" title="固定标签，由教具档案带入，不可移除或编辑">
                    <span className="chip__lock-glyph" aria-hidden="true">
                      <LockGlyph />
                    </span>
                    <span className="chip__text">{tag.label}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="chip__label"
                    onClick={() => startEdit(tag)}
                    title="点击编辑这枚标签的显示文字"
                    aria-label={`编辑标签「${tag.label}」的显示文字`}
                  >
                    <span className="chip__text">{tag.label}</span>
                    <PencilGlyph />
                  </button>
                )}

                {tag.locked ? (
                  <span className="chip__lock" title="固定标签，不可移除" aria-label="固定标签，不可移除">
                    <LockGlyph />
                  </span>
                ) : (
                  editing?.id !== tag.id && (
                    <button
                      type="button"
                      className="chip__remove"
                      aria-label={`移除标签「${tag.label}」`}
                      title={`移除「${tag.label}」`}
                      onClick={() => removeTag(tag.id, 'chip')}
                    >
                      <CloseIcon />
                    </button>
                  )
                )}
              </li>
            </Fragment>
          ))}

          {insertAt === tags.length && (
            <button
              type="button"
              className="insert-marker"
              aria-label="插入位置标记：新标签将追加在末尾，点击取消插入位置"
              title="新标签将插在末尾；点击取消"
              onClick={() => setInsertAt(null)}
            >
              <span className="insert-marker__line" />
            </button>
          )}

          <div className="tag-input-wrap" role="presentation">
            <input
              ref={inputRef}
              id={inputId}
              className="tag-input"
              type="text"
              value={draft}
              placeholder={
                insertAt !== null
                  ? insertAnchorLabel
                    ? `在「${insertAnchorLabel}」前输入，回车插入`
                    : '在末尾输入，回车添加'
                  : placeholder
              }
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={panelOpen && sug.status !== 'idle'}
              aria-controls={listboxId}
              aria-activedescendant={
                activeSug >= 0 && sug.status === 'ready' ? `${listboxId}-opt-${activeSug}` : undefined
              }
              aria-describedby={statusId}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
              onChange={handleChange}
              onKeyDown={handleInputKeyDown}
              onFocus={handleFocus}
              onPaste={handlePaste}
            />
          </div>
        </div>

        {panelOpen && sug.status !== 'idle' && (
          <SuggestionPanel
            listboxId={listboxId}
            state={sug}
            providerName={provider.name}
            activeIndex={activeSug}
            onSelect={selectSuggestion}
            onHover={setActiveSug}
            onRetry={() => runSearch(draft)}
          />
        )}

        {insertAt !== null && (
          <div className="insert-hint" role="note">
            <span>
              插入位置：第 {insertAt + 1} 枚{insertAnchorLabel ? `「${insertAnchorLabel}」之前` : '（末尾）'}
            </span>
            <button type="button" className="insert-hint__cancel" onClick={() => setInsertAt(null)}>
              取消插入位置
            </button>
          </div>
        )}
      </div>

      <div className="alias-field__status" id={statusId} aria-live="polite">
        {notice && (
          <div className={`notice notice--${notice.tone}`} role="status">
            <span className="notice__text">{notice.text}</span>
            {notice.tagId && (
              <button
                type="button"
                className="btn btn--tiny btn--outline notice__action"
                onClick={() => notice.tagId && locateTag(notice.tagId)}
              >
                <LocateIcon /> {notice.actionLabel ?? '定位标签'}
              </button>
            )}
            <button
              type="button"
              className="icon-btn notice__close"
              aria-label="关闭提示"
              onClick={() => setNotice(null)}
            >
              <CloseIcon />
            </button>
          </div>
        )}
      </div>

      {report && (
        <ImportReport
          report={report}
          tags={tags}
          onLocate={locateTag}
          onEditExisting={(tagId) => {
            const target = tagsRef.current.find((t) => t.id === tagId)
            if (target) {
              startEdit(target)
              // 等编辑输入框挂载后聚焦
              requestAnimationFrame(() => {
                const input = chipRefs.current.get(tagId)?.querySelector('input.chip__edit-input')
                ;(input as HTMLInputElement | null)?.focus()
              })
            }
          }}
          onClose={() => setReport(null)}
        />
      )}

      <p className="alias-field__hint">
        <kbd>Enter</kbd>/<kbd>空格</kbd> 添加 · <kbd>↑</kbd><kbd>↓</kbd> 选建议 · 空输入 <kbd>←</kbd> 走标签 ·{' '}
        <kbd>Backspace</kbd> 删末枚 · 悬停标签点 <span className="hint-plus">＋</span> 插到中间 · 点文字编辑
      </p>
      <p className="alias-field__hint alias-field__hint--muted">{hint}</p>
    </div>
  )
})

/** 锁图标小包装（避免在 chip 里重复传 props） */
function LockGlyph() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  )
}

function PencilGlyph() {
  return (
    <svg className="chip__pencil" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}
