import { useEffect, useState } from 'react'
import type { AccountProfileSummary, ArticleSummary } from '../../../shared/contracts'
import type { RouteId } from './Layout'
import { errorMessage, formatDate } from '../lib'
import { Select } from './Select'
import { Pagination } from './Pagination'
import { EmptyState } from './EmptyState'
import { MoreHorizontal, Search } from 'lucide-react'

// Use the actual scroll viewport, not the window, when choosing the opening side.
function placeWorkMenu(menu: HTMLDetailsElement): void {
  if (!menu.open) return
  const panel = menu.querySelector('div')
  const viewport = menu.closest('.page-workspace')
  if (!panel || !viewport) return
  const bounds = viewport.getBoundingClientRect()
  const trigger = menu.getBoundingClientRect()
  const availableBelow = Math.min(bounds.bottom, window.innerHeight) - trigger.bottom
  const availableAbove = trigger.top - Math.max(bounds.top, 0)
  menu.toggleAttribute('data-above', availableBelow < panel.offsetHeight + 8 && availableAbove > availableBelow)
}

/** Results are paged by the database; never infer workflow stages that are not recorded. */
export function WorkBoard({ accounts, onNavigate }: { accounts: AccountProfileSummary[]; onNavigate(route: RouteId, params?: Record<string, string>): void }): React.JSX.Element {
  const [items, setItems] = useState<ArticleSummary[]>([])
  const [total, setTotal] = useState(0)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [accountId, setAccountId] = useState('')
  const [page, setPage] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  useEffect(() => window.moliu.generation.events(event => {
    if (event.status === 'done' && event.domain === 'articles') setRetry(value => value + 1)
  }), [])
  useEffect(() => { const timer = setTimeout(() => { setSearch(query); setPage(0) }, 250); return () => clearTimeout(timer) }, [query])
  useEffect(() => {
    let alive = true
    setLoading(true); setError('')
    void window.moliu.articles.listSummaries({ limit: 12, offset: page * 12, search, accountId: accountId || undefined }).then(result => {
      if (!alive) return
      setItems(result.items); setTotal(result.total); setLoading(false)
    }).catch(reason => { if (alive) { setError(errorMessage(reason)); setLoading(false) } })
    return () => { alive = false }
  }, [page, search, accountId, retry])
  return <section className="home-work-board" aria-labelledby="work-board-title">
    <header>
      <div className="home-board-heading"><h3 id="work-board-title">作品管理</h3><span className="micro-copy">{total} 篇</span></div>
      <div className="home-board-filters"><label className="search-field"><Search size={16} aria-hidden="true" /><input type="search" aria-label="搜索作品" value={query} placeholder="搜索标题或正文…" onChange={event => setQuery(event.target.value)} /></label><Select ariaLabel="筛选作品账号" value={accountId} onChange={value => { setAccountId(value); setPage(0) }} options={[{ value: '', label: '全部账号' }, ...accounts.map(account => ({ value: account.id, label: account.name }))]} /></div>
    </header>
    {loading ? <p className="micro-copy">正在读取作品…</p> : error ? <p className="inline-alert" role="alert">作品读取失败：{error} <button className="text-button" onClick={() => setRetry(value => value + 1)}>重试</button></p> : items.length ? <div className="home-board-list">{items.map(item => <article key={item.id}>
      <div>
        <strong title={item.draftTitle || item.title}>{item.draftTitle || item.title}</strong>
        <p className="micro-copy">{item.hasWorkDraft && '本地暂存 · '}{accounts.find(account => account.id === item.accountId)?.name ?? '未绑定账号'} · 更新于 {formatDate(item.updatedAt)}</p>
      </div>
      <div className="home-board-actions"><button className="button secondary compact" onClick={() => onNavigate('articles', { articleId: item.id })}>继续写作</button><details
        className="home-board-more"
        name="work-board-actions"
        onToggle={event => placeWorkMenu(event.currentTarget)}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false
        }}
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus()
        }}
      ><summary aria-label={`${item.draftTitle || item.title}的更多操作`}><MoreHorizontal size={18} aria-hidden="true" /></summary><div><button onClick={() => onNavigate('reviews', { articleId: item.id })}>评审</button><button onClick={() => onNavigate('layouts', { articleId: item.id })}>排版</button></div></details></div>
    </article>)}</div> : (query || accountId) ? <p className="micro-copy">没有找到匹配的作品。</p> :
      <EmptyState title="还没有作品" actionLabel="新建空白稿" onAction={() => onNavigate('articles', { blank: '1' })} />}
    {!loading && !error && <Pagination className="home-board-pages" page={page} pageSize={12} total={total} onPageChange={setPage} />}
  </section>
}
