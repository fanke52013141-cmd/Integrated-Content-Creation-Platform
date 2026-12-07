import { useEffect, useState } from 'react'
import type { ArticleSummary } from '../../../shared/contracts'
import { Select, type SelectOption } from './Select'
import { Pagination } from './Pagination'
import { errorMessage, formatTimedDate } from '../lib'

/** 选择器服务端搜索分页，当前项独立加载，不限制在最近 500 篇。 */
export function ArticlePicker({ value, onChange, disabled }: { value: string; onChange(id: string): void; disabled?: boolean }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [items, setItems] = useState<ArticleSummary[]>([])
  const [selected, setSelected] = useState<ArticleSummary | null>(null)
  const [total, setTotal] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    const timer = window.setTimeout(() => { void window.moliu.articles.listSummaries({ search: query, offset: page * 30, limit: 30, sort: 'created' }).then(result => {
      if (alive) { setItems(result.items); setTotal(result.total); setError('') }
    }).catch(reason => { if (alive) setError(errorMessage(reason)) }) }, 200)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [query, page])
  useEffect(() => {
    let alive = true
    setSelected(null)
    if (value) void window.moliu.articles.getSummary(value).then(result => { if (alive) setSelected(result) }).catch(reason => { if (alive) setError(errorMessage(reason)) })
    return () => { alive = false }
  }, [value])
  const toOption = (item: ArticleSummary): SelectOption => ({
    value: item.id,
    label: item.title,
    hint: `${item.status === 'locked' ? '已锁定' : '草稿'} · 第 ${item.versionCount} 版 · ${formatTimedDate(item.createdAt)}`
  })
  return <div className="article-picker">
    <Select
      value={value}
      onChange={onChange}
      disabled={disabled}
      placeholder="选择文章"
      ariaLabel="选择文章"
      emptyText="暂无文章"
      options={items.map(toOption)}
      remoteSearch={{
        selectedOption: selected ? toOption(selected) : undefined,
        onQueryChange: (next) => {
          if (next !== query || page !== 0) setItems([])
          setQuery(next)
          setPage(0)
        },
        footer: total > 30 ? <Pagination className="article-picker-pagination" page={page} pageSize={30} total={total} disabled={disabled} onPageChange={setPage} /> : undefined
      }}
    />
    {error && <p role="alert">{error}</p>}
  </div>
}
