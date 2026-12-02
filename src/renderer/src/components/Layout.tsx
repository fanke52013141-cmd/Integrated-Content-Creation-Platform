import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  FolderArchive,
  Braces,
  Check,
  ChevronRight,
  CircleUserRound,
  Flame,
  House,
  Image,
  LoaderCircle,
  LockKeyhole,
  KeyRound,
  Newspaper,
  PenLine,
  Send,
  Settings2,
  Sparkles,
  WandSparkles,
  FileText,
  Palette,
  ListChecks,
  RefreshCw
} from 'lucide-react'
import type { AccountProfileSummary, ProviderSummary } from '../../../shared/contracts'
import {
  HOME_STAGE,
  RESOURCE_ROUTES,
  ROUTE_GROUPS,
  ROUTE_LABELS,
  WORKBAR_STAGES,
  buildSidebarGroups,
  type RouteId
} from '../../../shared/creation-flow'
import { WorkBar } from './WorkContext'
import { useActiveWork } from '../active-work'

/**
 * 侧边栏图标表：仅提供视觉，不参与顺序 —— 顺序统一由 shared/creation-flow 决定。
 * 新增页面时在此登记图标即可，不必改导航结构。
 */
const NAV_ICONS: Partial<Record<RouteId, typeof CircleUserRound>> = {
  home: House,
  accounts: CircleUserRound,
  hotspots: Flame,
  topics: Sparkles,
  frameworks: WandSparkles,
  articles: PenLine,
  reviews: FileText,
  visuals: Image,
  layouts: Palette,
  publishing: Send,
  materials: Newspaper,
  platforms: KeyRound
}

/** 总览入口 */
const homeNavItem = { id: HOME_STAGE.id as RouteId, label: HOME_STAGE.sidebarLabel, icon: NAV_ICONS.home! }

/** 侧边栏分组：完全由 creation-flow 派生，顺序与顶部流水线严格一致 */
const sidebarGroups = buildSidebarGroups()

const resourceItems = RESOURCE_ROUTES.map((id) => ({
  id,
  label: ROUTE_LABELS[id],
  icon: NAV_ICONS[id] ?? Newspaper
}))

export type { RouteId }

interface LayoutProps {
  route: RouteId
  providers: ProviderSummary[]
  accounts: AccountProfileSummary[]
  currentAccount?: AccountProfileSummary
  /** 全局生成任务提示文案（如「正在生成选题…」），为空时不显示 */
  generationLabel?: string
  children: React.ReactNode
  onNavigate(route: RouteId, params?: Record<string, string>): void
  onSwitchAccount(id: string): void
  onShowTasks(): void
}

const routeBreadcrumbs = (route: RouteId): { group: string; label: string } => ({
  group: ROUTE_GROUPS[route] ?? '',
  label: ROUTE_LABELS[route] ?? route
})

export function Layout({
  route,
  providers,
  accounts,
  currentAccount,
  generationLabel,
  children,
  onNavigate: navigate,
  onSwitchAccount,
  onShowTasks
}: LayoutProps): React.JSX.Element {
  const contentRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    contentRef.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [route])
  const { work } = useActiveWork()
  const onNavigate = (next: RouteId, params?: Record<string, string>): void => {
    // 成稿之后的阶段默认携带当前作品；阶段集合来自 creation-flow 单一事实来源，不再手写副本
    const carriesWork = WORKBAR_STAGES.some((stage) => stage.id === next)
    navigate(next, params ?? (carriesWork && work ? { articleId: work.articleId } : undefined))
  }

  const usableProviders = providers.filter((item) => item.enabled && item.hasApiKey)
  const crumb = routeBreadcrumbs(route)
  const gatewayReady = usableProviders.length > 0
  // 只有真正通过连通性验证才显示绿色，避免用"配置已保存"冒充"已连通"
  const gatewayState = usableProviders.length === 0 ? undefined
    : usableProviders.some((item) => item.verification.verified)
      ? { state: 'ready', label: '模型网关已验证连通' }
      : usableProviders.some((item) => item.verification.lastTestStatus === 'failure')
        ? { state: 'failed', label: '模型网关最近一次验证失败' }
        : { state: 'unverified', label: '模型网关已配置，尚未验证连通' }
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
      <a href="#main" className="skip-link">跳到主内容</a>
      <aside className="sidebar">
        <button className="brand" onClick={() => onNavigate('home')} aria-label="返回创作台">
          <span className="brand-mark" aria-hidden="true"><PenLine size={20} /></span>
          <span>
            <strong>心流</strong>
          </span>
        </button>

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
              <div className="nav-group nav-group-flow" key={group.title}>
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
        </nav>

        {/* 系统：与「创作」「资源」并列的第三组（2026-10-06）。
              网关状态点留在「AI 服务」行内——它是该行的状态，不是组的状态。 */}
        <div className="sidebar-system">
          <span className="nav-group-title">系统</span>
          <button className={`nav-item ${route === 'data' ? 'active' : ''}`} onClick={() => onNavigate('data')}><span className="nav-icon"><FolderArchive size={16} /></span><span>数据与备份</span></button>
          <button
            className={`nav-item ${route === 'providers' ? 'active' : ''}`}
            onClick={() => onNavigate('providers')}
          >
            <span className="nav-icon"><Settings2 size={16} /></span>
            <span>AI 服务</span>
            {gatewayState && (
              <span className={`gateway-status-dot ${gatewayState.state}`} title={gatewayState.label} aria-label={gatewayState.label} />
            )}
          </button>
          <button
            className={`nav-item ${route === 'platforms' ? 'active' : ''}`}
            onClick={() => onNavigate('platforms')}
          >
            <span className="nav-icon"><KeyRound size={16} /></span>
            <span>平台授权</span>
          </button>
          <button
            className={`nav-item ${route === 'prompts' ? 'active' : ''}`}
            onClick={() => onNavigate('prompts')}
          >
            <span className="nav-icon"><Braces size={16} /></span>
            <span>提示词</span>
          </button>
        </div>
      </aside>

      <section className="app-main">
        <header className="topbar">
          <div className="topbar-context">
            <nav className="breadcrumb" aria-label="面包屑">
              <span className="breadcrumb-item">{crumb.group}</span>
              <ChevronRight size={16} className="breadcrumb-sep" />
              <span className="breadcrumb-item current">{crumb.label}</span>
            </nav>
            {generationLabel && (
              <span className="generation-chip" role="status">
                <LoaderCircle size={16} className="spin" />
                {generationLabel}
              </span>
            )}
          </div>
          <div className="topbar-actions">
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
            <button className="icon-button task-center-button" onClick={onShowTasks} aria-label="任务中心" title="任务中心"><ListChecks size={16} /></button>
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
                <span className="avatar">
                  {currentAccount?.name.slice(0, 1) || <CircleUserRound size={16} />}
                </span>
                  <strong>{currentAccount?.name || '尚未创建'}</strong>
                {currentAccount?.status === 'locked' && <LockKeyhole size={16} />}
              </button>
              {accountMenuOpen && accounts.length > 0 && (
                <div ref={accountMenuPanelRef} className="account-menu-popover" id="account-switcher" role="menu" aria-label="切换当前账号" onKeyDown={onAccountMenuKeyDown}>
                  <div className="account-menu-head">切换账号</div>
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
                      <span className="avatar">{account.name.slice(0, 1)}</span>
                      <span className="account-menu-item-main">
                        <strong>{account.name}</strong>
                        <small>{account.domain || account.intro || '未填写领域'}</small>
                      </span>
                      {account.status === 'locked' && <LockKeyhole size={16} className="account-menu-lock" />}
                      {account.isCurrent && <Check size={16} className="account-menu-check" />}
                    </button>
                  ))}
                  <button
                    className="account-menu-item manage"
                    role="menuitem"
                    onClick={() => {
                      setAccountMenuOpen(false)
                      onNavigate('accounts')
                    }}
                  >
                    <span className="avatar"><CircleUserRound size={16} /></span>
                    <span className="account-menu-item-main">
                      <strong>管理账号</strong>
                      <small>新建、编辑与切换定位</small>
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <WorkBar route={route} accounts={accounts} onNavigate={onNavigate} />
        <main key={route} id="main" className="content" ref={contentRef} tabIndex={-1}>{children}</main>
      </section>
    </div>
  )
}
