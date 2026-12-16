import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface SelectOption {
  value: string
  label: string
  /** 副标题，例如“默认”“草稿”“v2”，靠右显示 */
  hint?: string
  /** 保留未展开显示的检索词（例如主题性格）。 */
  keywords?: string
  swatch?: string
}

interface SelectProps {
  value: string
  options: SelectOption[]
  onChange(value: string): void
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  /** 选项为空时的提示 */
  emptyText?: string
  /** 覆盖"多少个选项起启用搜索框"，一般不传 */
  searchable?: boolean
  remoteSearch?: { query: string; onChange(query: string): void; placeholder: string; selectedOption?: SelectOption; footer?: React.ReactNode }
  autoFocus?: boolean
  /** 标题与来源都需可见时展开较宽的选项面板，仍限制在视口内。 */
  detailed?: boolean | 'stacked'
}

// 超过这个数量，滚动找选项就比重打一遍标题更累（作品多起来后下拉尤其明显）
const SEARCH_THRESHOLD = 12

function revealOption(list: HTMLUListElement | null, index: number): void {
  const item = list?.querySelector<HTMLLIElement>(`[data-index="${index}"]`)
  if (!list || !item) return
  const bounds = list.getBoundingClientRect()
  const option = item.getBoundingClientRect()
  if (option.top < bounds.top) list.scrollTop -= bounds.top - option.top
  else if (option.bottom > bounds.bottom) list.scrollTop += option.bottom - bounds.bottom
}

/**
 * Apple 风格自定义下拉。
 * - portal + fixed 定位，避免被父容器 overflow 裁切
 * - 键盘导航：↑/↓/Enter/Esc/Home/End；选项多时顶部自动出现搜索框
 * - 选中项蓝色对勾，hover 态高亮
 * - 点击外部、Escape、选中后自动关闭
 * - 不依赖任何第三方库
 */
export function Select({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  ariaLabel,
  emptyText = '暂无选项',
  searchable,
  remoteSearch,
  autoFocus = false,
  detailed = false
}: SelectProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const allowSearch = Boolean(remoteSearch) || (searchable ?? options.length > SEARCH_THRESHOLD)
  const visible = useMemo(() => {
    if (remoteSearch) return options
    const keyword = query.trim().toLowerCase()
    if (!allowSearch || !keyword) return options
    return options.filter((option) => `${option.label} ${option.hint ?? ''} ${option.keywords ?? ''}`.toLowerCase().includes(keyword))
  }, [allowSearch, options, query, remoteSearch])
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(0, options.findIndex((option) => option.value === value))
  )
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({
    position: 'fixed',
    left: -9999,
    top: -9999,
    minWidth: 0
  })
  const listId = useId()

  const selected = options.find((option) => option.value === value) ?? remoteSearch?.selectedOption

  // 打开时定位 popover，并监听 resize/scroll
  const positionPopover = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const POPOVER_MAX_HEIGHT = 320
    const GAP = 6
    const EDGE = 8
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - GAP - EDGE)
    const spaceAbove = Math.max(0, rect.top - GAP - EDGE)
    const openBelow = spaceBelow >= Math.min(POPOVER_MAX_HEIGHT, spaceAbove) || spaceAbove < 160
    const maxHeight = openBelow
      ? Math.min(POPOVER_MAX_HEIGHT, spaceBelow)
      : Math.min(POPOVER_MAX_HEIGHT, spaceAbove)
    const width = Math.min(detailed ? Math.max(rect.width, 480) : rect.width, window.innerWidth - EDGE * 2)
    setPopoverStyle({
      position: 'fixed',
      left: Math.max(EDGE, Math.min(rect.left, window.innerWidth - width - EDGE)),
      right: 'auto',
      // Anchor the bottom edge when opening upwards so short and dynamically
      // filtered lists stay adjacent to the trigger without measuring height.
      top: openBelow ? rect.bottom + GAP : 'auto',
      bottom: openBelow ? 'auto' : window.innerHeight - rect.top + GAP,
      width,
      minWidth: 0,
      maxHeight: Math.max(0, maxHeight),
      // 必须高于模态遮罩(1100)与 toast(1200)，模态内下拉（如热点智能筛选）才能正常展开点选
      zIndex: 1300
    })
  }, [detailed])

  useLayoutEffect(() => {
    if (!open) return
    positionPopover()
    const onWindowChange = (): void => positionPopover()
    window.addEventListener('resize', onWindowChange)
    window.addEventListener('scroll', onWindowChange, true)
    return () => {
      window.removeEventListener('resize', onWindowChange)
      window.removeEventListener('scroll', onWindowChange, true)
    }
  }, [open, positionPopover])

  // 打开时定位到选中项；带搜索框时直接把焦点交给它，打字即可收窄。
  // 短列表也必须把焦点移进 listbox，否则方向键仍会落在触发按钮上。
  // 焦点转移必须同步完成：React 提交后 DOM 已就绪，rAF 会让焦点晚一帧，
  // 自动化断言和快速键盘操作都可能跑在它前面。
  useEffect(() => {
    if (!open) return
    if (allowSearch) {
      searchRef.current?.focus({ preventScroll: true })
      return
    }
    listRef.current?.focus({ preventScroll: true })
  }, [open, allowSearch])

  // 点击外部、Escape 关闭。焦点多半还在触发器上（弹层是 portal），所以 Escape 必须挂在文档上
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229 || event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const selectOption = useCallback((option: SelectOption): void => {
    onChange(option.value)
    setOpen(false)
    requestAnimationFrame(() => triggerRef.current?.focus())
  }, [onChange])

  const openMenu = (): void => {
    // 在 portal 挂载前清空上一次筛选，否则可见索引 0 对应的并不是当前选中项。
    if (remoteSearch) remoteSearch.onChange('')
    else setQuery('')
    setActiveIndex(Math.max(0, options.findIndex(option => option.value === value)))
    setOpen(true)
  }

  const onTriggerKeydown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      openMenu()
    }
  }

  const onListKeydown = (event: React.KeyboardEvent): void => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.target instanceof HTMLButtonElement) return
    if (event.key === 'Tab') {
      if (remoteSearch && !event.shiftKey && popoverRef.current?.querySelector('button:not(:disabled)')) return
      // The list lives in a portal outside the dialog. Return focus to the
      // trigger before the browser / dialog advances to the next control.
      setOpen(false)
      triggerRef.current?.focus()
      return
    }
    // 正在搜索框里打字时，Home/End 属于光标移动，不能被列表抢走
    const typing = event.target instanceof HTMLInputElement && event.target.value.length > 0
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((current) => Math.max(0, Math.min(visible.length - 1, current + 1)))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((current) => Math.max(0, current - 1))
      return
    }
    if (typing && (event.key === 'Home' || event.key === 'End')) return
    if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(0)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(visible.length - 1)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const option = visible[Math.min(activeIndex, visible.length - 1)]
      if (option) selectOption(option)
    }
  }

  // 滚动时保持 active 项可见
  useEffect(() => {
    if (!open) return
    revealOption(listRef.current, activeIndex)
  }, [activeIndex, open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`select-trigger ${open ? 'open' : ''} ${disabled ? 'disabled' : ''}`}
        disabled={disabled}
        title={detailed && selected ? [selected.label, selected.hint].filter(Boolean).join(' · ') : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-controls={open ? listId : undefined}
        data-autofocus={autoFocus ? '' : undefined}
        onClick={() => open ? setOpen(false) : openMenu()}
        onKeyDown={onTriggerKeydown}
      >
        <span className={`select-value ${selected ? '' : 'placeholder'}`}>
          {selected ? selected.label : value ? '所选项已不可用，请重新选择' : placeholder}
        </span>
        <ChevronDown size={16} className={`select-chevron ${open ? 'up' : ''}`} />
      </button>

      {open && createPortal(
        <div ref={popoverRef} className={detailed === 'stacked' ? 'select-popover select-detailed select-stacked' : detailed ? 'select-popover select-detailed' : 'select-popover'} style={popoverStyle} onKeyDown={onListKeydown} onBlur={remoteSearch ? event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false)
        } : undefined}>
          {!options.length && !remoteSearch ? (
            <div className="select-empty">{emptyText}</div>
          ) : (
            <>
              {allowSearch && (
                <input
                  ref={searchRef}
                  className="select-search"
                  name="selectSearch"
                  autoComplete="off"
                  value={remoteSearch?.query ?? query}
                  placeholder={remoteSearch?.placeholder ?? '输入关键词筛选…'}
                  aria-label={ariaLabel ? `${ariaLabel}：筛选选项` : '筛选选项'}
                  onChange={(event) => { if (remoteSearch) remoteSearch.onChange(event.target.value); else setQuery(event.target.value); setActiveIndex(0) }}
                />
              )}
              {visible.length ? (
                <ul
                  ref={listRef}
                  id={listId}
                  role="listbox"
                  tabIndex={-1}
                  aria-label={ariaLabel}
                  aria-activedescendant={`${listId}-option-${activeIndex}`}
                  className="select-list"
                >
                  {visible.map((option, index) => {
                    const isSelected = option.value === value
                    const isActive = index === activeIndex
                    return (
                      <li
                        key={`${option.value}:${index}`}
                        id={`${listId}-option-${index}`}
                        data-index={index}
                        role="option"
                        aria-selected={isSelected}
                        className={`select-option ${isSelected ? 'selected' : ''} ${isActive ? 'active' : ''}`}
                        onClick={() => selectOption(option)}
                        onMouseMove={() => setActiveIndex(index)}
                      >
                        <span className="select-option-label" title={option.label}>
                          {option.swatch && <span className="select-swatch" aria-hidden="true" style={{ backgroundColor: option.swatch }} />}
                          {option.label}
                        </span>
                        {option.hint && <span className="select-option-hint" title={option.hint}>{option.hint}</span>}
                        {isSelected && <Check size={16} className="select-option-check" />}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <div className="select-empty">{remoteSearch ? emptyText : '没有匹配的选项'}</div>
              )}
              {remoteSearch?.footer}
            </>
          )}
        </div>,
        document.body
      )}
    </>
  )
}
