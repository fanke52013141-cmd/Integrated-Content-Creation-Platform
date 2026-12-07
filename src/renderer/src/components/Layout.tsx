import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  FolderArchive,
  Braces,
  CircleUserRound,
  ChartNoAxesColumnIncreasing,
  LayoutGrid,
  Image,
  Layers,
  Lightbulb,
  LoaderCircle,
  FolderOpen,
  PenLine,
  Send,
  Settings2,
  Target,
  FileCheck,
  PanelsTopLeft,
  ListTodo,
  RefreshCw
} from 'lucide-react'
import type { AccountProfileSummary, ProviderSummary } from '../../../shared/contracts'
import {
  HOME_STAGE,
  RESOURCE_ROUTES,
  ROUTE_LABELS,
  WORKBAR_STAGES,
  buildSidebarGroups,
  type RouteId
} from '../../../shared/creation-flow'
import type { ActiveWork } from '../active-work'

/**
 * 侧边栏图标表：仅提供视觉，不参与顺序 —— 顺序统一由 shared/creation-flow 决定。
 * 新增页面时在此登记图标即可，不必改导航结构。
 */
const NAV_ICONS: Partial<Record<RouteId, typeof CircleUserRound>> = {
  home: LayoutGrid,
  accounts: Target,
  hotspots: ChartNoAxesColumnIncreasing,
  topics: Lightbulb,
  frameworks: Layers,
  articles: PenLine,
  reviews: FileCheck,
  visuals: Image,
  layouts: PanelsTopLeft,
  publishing: Send,
  materials: FolderOpen
}

/** 总览入口 */
const homeNavItem = { id: HOME_STAGE.id as RouteId, label: HOME_STAGE.sidebarLabel, icon: NAV_ICONS.home! }

/** 侧边栏分组：完全由 creation-flow 派生，与作品阶段使用同一流程定义 */
const sidebarGroups = buildSidebarGroups()

const resourceItems = RESOURCE_ROUTES.map((id) => ({
  id,
  label: ROUTE_LABELS[id],
  icon: NAV_ICONS[id] ?? FolderOpen
}))

export type { RouteId }

interface LayoutProps {
  route: RouteId
  providers: ProviderSummary[]
  accounts: AccountProfileSummary[]
  currentAccount?: AccountProfileSummary
  /** 当前作品上下文：在成稿后 5 阶段展示顶部轻量进度条 */
  activeWork?: ActiveWork | null
  /** 全局生成任务提示文案（如「正在生成选题…」），为空时不显示 */
  generationLabel?: string
  children: React.ReactNode
  onNavigate(route: RouteId, params?: Record<string, string>): void
  onSwitchAccount(id: string): void
  onShowTasks(): void
}

export function Layout({
  route,
  providers,
  accounts,
  currentAccount,
  activeWork,
  generationLabel,
  children,
  onNavigate,
  onSwitchAccount,
  onShowTasks
}: LayoutProps): React.JSX.Element {
  const contentRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    contentRef.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [route])
  const usableProviders = providers.filter((item) => item.enabled && item.hasApiKey)
  const gatewayReady = usableProviders.length > 0
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement>(null)
  const accountTriggerRef = useRef<HTMLButtonElement>(null)
  const accountMenuPanelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!accountMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!accountMenuRef.current?.contains(event.target as Node)) setAccountMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [accountMenuOpen])

  useEffect(() => {
    if (!accountMenuOpen) return
    requestAnimationFrame(() => {
      const panel = accountMenuPanelRef.current
      const selected = panel?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      ;(selected ?? panel?.querySelector<HTMLButtonElement>('button'))?.focus()
    })
  }, [accountMenuOpen])

  const onAccountMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const panel = accountMenuPanelRef.current
    if (!panel) return
    const items = Array.from(panel.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]'))
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Tab') {
      setAccountMenuOpen(false)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      if (!items.length) return
      const nextIndex = event.key === 'Home' ? 0
        : event.key === 'End' ? items.length - 1
          : event.key === 'ArrowDown' ? (index + 1 + items.length) % items.length
            : (index - 1 + items.length) % items.length
      items[nextIndex]?.focus()
    }
  }

  useEffect(() => {
    if (!accountMenuOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setAccountMenuOpen(false)
      accountTriggerRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [accountMenuOpen])

  return (
    <div className="app-shell">
      <a href="#main" className="skip-link" onClick={(event) => {
        event.preventDefault()
        contentRef.current?.focus()
      }}>跳到主内容</a>
      <aside className="sidebar">
        <nav className="navigation" aria-label="主导航">
          <div className="nav-group">
            <span className="nav-group-title">{HOME_STAGE.group}</span>
            <button
              className={`nav-item ${route === homeNavItem.id ? 'active' : ''}`}
              onClick={() => onNavigate(homeNavItem.id)}
              aria-current={route === homeNavItem.id ? 'page' : undefined}
            >
              <span className="nav-icon">{(() => { const Icon = homeNavItem.icon; return <Icon size={16} /> })()}</span>
              <span>{homeNavItem.label}</span>
            </button>
          </div>

          {/* 创作入口始终可见，较矮窗口通过导航区自身滚动访问。 */}
          {sidebarGroups.map((group) => {
            return (
              <div className="nav-group" key={group.title}>
                <span className="nav-group-title">{group.title}</span>
                {group.items.map((stage) => {
                const Icon = NAV_ICONS[stage.id] ?? CircleUserRound
                return (
                  <button
                    key={stage.id}
                    className={`nav-item ${route === stage.id ? 'active' : ''}`}
                    onClick={() => onNavigate(stage.id)}
                    aria-current={route === stage.id ? 'page' : undefined}
                  >
                    <span className="nav-icon"><Icon size={16} /></span>
                    <span>{stage.sidebarLabel}</span>
                  </button>
                )
                })}
              </div>
            )
          })}

          {/* 资源区：素材库是输入来源而非创作阶段，单独分区避免与主链路混读 */}
          {resourceItems.length > 0 && (
            <div className="nav-group nav-group-resources">
              <span className="nav-group-title">资源</span>
              {resourceItems.map((item) => {
                const Icon = item.icon
                return (
                  <button
                    key={item.id}
                    className={`nav-item ${route === item.id ? 'active' : ''}`}
                    onClick={() => onNavigate(item.id)}
                    aria-current={route === item.id ? 'page' : undefined}
                  >
                    <span className="nav-icon"><Icon size={16} /></span>
                    <span>{item.label}</span>
                  </button>
                )
              })}
            </div>
          )}

          <div className="nav-group">
            <span className="nav-group-title">系统</span>
            <button className={`nav-item ${route === 'data' ? 'active' : ''}`} onClick={() => onNavigate('data')} aria-current={route === 'data' ? 'page' : undefined}><span className="nav-icon"><FolderArchive size={16} /></span><span>数据备份</span></button>
            <button
              className={`nav-item ${route === 'providers' ? 'active' : ''}`}
              onClick={() => onNavigate('providers')}
              aria-current={route === 'providers' ? 'page' : undefined}
            >
              <span className="nav-icon"><Settings2 size={16} /></span>
              <span>模型配置</span>
            </button>
            <button
              className={`nav-item ${route === 'prompts' ? 'active' : ''}`}
              onClick={() => onNavigate('prompts')}
              aria-current={route === 'prompts' ? 'page' : undefined}
            >
              <span className="nav-icon"><Braces size={16} /></span>
              <span>提示词</span>
            </button>
          </div>
        </nav>

        <footer className="sidebar-tools" aria-label="账号与应用工具">
          {generationLabel && <span className="sidebar-task-status" role="status" title={generationLabel}>{generationLabel}</span>}
          <div className="sidebar-tool-actions">
            <button
              className="button ghost compact task-center-button"
              onClick={onShowTasks}
              aria-haspopup="dialog"
              title={generationLabel || '查看生成进度、结果与失败原因'}
            >
              {generationLabel ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <ListTodo size={16} aria-hidden="true" />}
              <span>生成任务</span>
            </button>
            {!gatewayReady && route !== 'providers' && (
              <button
                className="gateway-alert"
                onClick={() => onNavigate('providers', { returnTo: route })}
                title="模型网关尚未配置，智能生成功能暂不可用。点击去配置"
                aria-label="模型网关未配置，点击去配置"
              >
                <AlertTriangle size={16} />
              </button>
            )}
            <button
              className="icon-button"
              onClick={() => void window.moliu.app.reloadApp()}
              aria-label="重载应用"
              title="重载应用（加载最新代码）"
            >
              <RefreshCw size={16} />
            </button>
          </div>
          <div className="account-menu" ref={accountMenuRef}>
            <button
              ref={accountTriggerRef}
              className={`account-chip ${accountMenuOpen ? 'open' : ''}`}
              onClick={() => {
                if (accounts.length) setAccountMenuOpen((open) => !open)
                else onNavigate('accounts')
              }}
              title={accounts.length ? '切换当前账号' : '创建第一个账号'}
              aria-haspopup={accounts.length ? 'menu' : undefined}
              aria-expanded={accounts.length ? accountMenuOpen : undefined}
              aria-controls={accounts.length ? 'account-switcher' : undefined}
            >
              <span>{currentAccount?.name || '创建账号'}</span>
            </button>
            {accountMenuOpen && accounts.length > 0 && (
              <div ref={accountMenuPanelRef} className="account-menu-popover" id="account-switcher" role="menu" aria-label="切换当前账号" onKeyDown={onAccountMenuKeyDown}>
                {accounts.map((account) => (
                  <button
                    key={account.id}
                    className={`account-menu-item ${account.isCurrent ? 'selected' : ''}`}
                    role="menuitemradio"
                    aria-checked={account.isCurrent}
                    onClick={() => {
                      setAccountMenuOpen(false)
                      if (!account.isCurrent) onSwitchAccount(account.id)
                      requestAnimationFrame(() => accountTriggerRef.current?.focus())
                    }}
                  >
                    <span>{account.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </footer>
      </aside>

      <section className="app-main">
        <div className="global-toast-slot" role="region" aria-label="通知" tabIndex={0} />
        {(() => {
          const stageIndex = WORKBAR_STAGES.findIndex((stage) => stage.id === route)
          if (stageIndex < 0 || !activeWork?.articleId) return null
          const nextStage = WORKBAR_STAGES[stageIndex + 1]
          return (
            <nav className="work-stage-bar" aria-label="当前作品阶段">
              <span className="work-stage-title" title={activeWork.title}>
                <strong>{activeWork.title}</strong>
                <small>V{activeWork.versionCount}</small>
                {activeWork.dirty && <span className="unsaved-dot">未保存</span>}
              </span>
              <ol className="work-stage-steps">
                {WORKBAR_STAGES.map((stage, index) => {
                  const isCurrent = stage.id === route
                  const isPassed = index < stageIndex
                  return (
                    <li key={stage.id}>
                      <button
                        type="button"
                        className={`work-stage-step ${isCurrent ? 'active' : isPassed ? 'passed' : ''}`}
                        aria-current={isCurrent ? 'step' : undefined}
                        onClick={() => {
                          if (!isCurrent) onNavigate(stage.id, { articleId: activeWork.articleId })
                        }}
                      >
                        <span className="work-stage-num">{index + 1}</span>
                        <span>{stage.workBarLabel ?? stage.label}</span>
                      </button>
                    </li>
                  )
                })}
              </ol>
              {nextStage && (
                <button
                  type="button"
                  className="button ghost compact work-stage-next"
                  onClick={() => onNavigate(nextStage.id, { articleId: activeWork.articleId })}
                >
                  下一步：{nextStage.workBarLabel ?? nextStage.label} →
                </button>
              )}
            </nav>
          )
        })()}
        <main key={route} id="main" className="content" ref={contentRef} tabIndex={-1}>{children}</main>
      </section>
    </div>
  )
}
