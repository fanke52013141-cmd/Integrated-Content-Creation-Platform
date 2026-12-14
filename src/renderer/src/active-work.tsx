import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ArticleStatus } from '../../shared/contracts'
import type { PublishLayoutTarget } from '../../shared/publish-layout'
import { ALL_ROUTE_IDS } from '../../shared/creation-flow'
import type { RouteId } from './components/Layout'

/**
 * 当前作品上下文：一篇文章在框架→成稿→评审→配图→排版→发布之间始终是同一篇。
 * 各页面只负责「报告自己正在处理哪篇」，页头与跨页跳转读这里，避免每页重新选一遍。
 */
export interface ActiveWork {
  articleId: string
  title: string
  accountId?: string
  versionCount: number
  status: ArticleStatus
  stage: RouteId
  dirty?: boolean
  savedMarkdown?: string
  currentVersionId?: string
  /** 仅用于从排版页经侧栏/快捷键交接当下预览，不在新会话复用。 */
  publishLayout?: PublishLayoutTarget | { articleId: string; chooseLayout: '1'; platform?: 'xiaohongshu' }
}

const STORAGE_KEY = 'moliu:active-work'

function isRouteId(value: unknown): value is RouteId {
  return typeof value === 'string' && (ALL_ROUTE_IDS as readonly string[]).includes(value)
}

interface ActiveWorkValue {
  work: ActiveWork | null
  setWork(work: ActiveWork | null): void
}

const ActiveWorkContext = createContext<ActiveWorkValue | null>(null)

function readStoredWork(): ActiveWork | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ActiveWork>
    if (!parsed.articleId || !parsed.title) return null
    return {
      articleId: parsed.articleId,
      title: parsed.title,
      accountId: parsed.accountId,
      versionCount: Number(parsed.versionCount) || 1,
      status: parsed.status === 'locked' ? 'locked' : 'draft',
      // 本地存储可能来自旧版本，或被手动修改。不要把未知阶段带回作品栏，
      // 否则「下一步」会失去正常的流程定位。
      stage: isRouteId(parsed.stage) ? parsed.stage : 'articles',
      dirty: Boolean(parsed.dirty)
    }
  } catch {
    return null
  }
}

export function ActiveWorkProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [work, setWorkState] = useState<ActiveWork | null>(() => readStoredWork())

  const setWork = useCallback((next: ActiveWork | null): void => {
    setWorkState((current) => {
      if (JSON.stringify(current) === JSON.stringify(next)) return current
      try {
        if (next) { const { savedMarkdown: _body, publishLayout: _layout, ...metadata } = next; localStorage.setItem(STORAGE_KEY, JSON.stringify(metadata)) }
        else localStorage.removeItem(STORAGE_KEY)
      } catch { /* 当前作品仍可在内存中继续使用 */ }
      return next
    })
  }, [])

  const value = useMemo(() => ({ work, setWork }), [work, setWork])
  return <ActiveWorkContext.Provider value={value}>{children}</ActiveWorkContext.Provider>
}

export function useActiveWork(): ActiveWorkValue {
  const context = useContext(ActiveWorkContext)
  if (!context) throw new Error('useActiveWork 必须在 ActiveWorkProvider 内使用')
  return context
}

/** 页面把当前选中作品上报给统一页头；未选中时不覆盖已有上下文 */
export function useReportWork(input: Partial<ActiveWork> & { articleId?: string }, stage: RouteId): void {
  const { setWork } = useActiveWork()
  const { articleId, title, accountId, versionCount, status, dirty, savedMarkdown, currentVersionId, publishLayout } = input
  useEffect(() => {
    if (!articleId || !title) return
    setWork({ articleId, title, accountId, versionCount: versionCount ?? 1, status: status ?? 'draft', stage, dirty, savedMarkdown, currentVersionId, publishLayout })
  }, [articleId, title, accountId, versionCount, status, dirty, savedMarkdown, currentVersionId, publishLayout, stage, setWork])
}

/** 打开某篇作品：写入上下文并跳到指定阶段 */
export function useOpenWork(): (articleId: string, stage?: RouteId) => Promise<ActiveWork | null> {
  const { setWork } = useActiveWork()
  return useCallback(async (articleId: string, stage: RouteId = 'articles') => {
    const article = await window.moliu.articles.get(articleId)
    if (!article) return null
    const next: ActiveWork = {
      articleId: article.id,
      title: articleTitleOf(article.rawMarkdown),
      accountId: article.accountId,
      versionCount: article.versionCount,
      status: article.status,
      savedMarkdown: article.rawMarkdown,
      currentVersionId: article.currentVersionId,
      stage
    }
    setWork(next)
    return next
  }, [setWork])
}

export function articleTitleOf(markdown: string): string {
  return markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() || '未命名文章'
}
