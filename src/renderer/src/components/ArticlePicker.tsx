import { useEffect, useState } from 'react'
import type { ArticleSummary } from '../../../shared/contracts'
import { Select } from './Select'
import { Pagination } from './Pagination'
import { errorMessage, formatTimedDate } from '../lib'

/** 选择器服务端搜索分页，当前项独立加载，不限制在最近 500 篇。 */
export function ArticlePicker({ value, onChange, disabled }: { value: string; onChange(id: string): void; disabled?: boolean }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<{ query: string; page: number; items: ArticleSummary[]; total: number; error?: string }>()
  const [selected, setSelected] = useState<ArticleSummary | null>(null)
  useEffect(() => {
    let alive = true
    const timer = window.setTimeout(() => { void window.moliu.articles.listSummaries({ search: query, offset: page * 30, limit: 30 }).then(result => {
      if (alive) setResult({ ...result, query, page })
    }).catch(reason => { if (alive) setResult({ query, page, items: [], total: 0, error: errorMessage(reason) }) }) }, 200)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [query, page])
  useEffect(() => {
    let alive = true
    setSelected(null)
    if (value) void window.moliu.articles.getSummary(value).then(result => { if (alive) setSelected(result) }).catch(() => { if (alive) setSelected(null) })
    return () => { alive = false }
  }, [value])
  const current = result?.query === query && result.page === page ? result : undefined
  const items = current?.items ?? []
  return <div className="article-picker">
    <Select
      detailed="stacked"
      value={value}
      onChange={onChange}
      disabled={disabled}
      ariaLabel="文章"
      placeholder="搜索或选择文章"
      emptyText={current ? current.error || '没有匹配的文章' : '正在读取文章…'}
      remoteSearch={{
        placeholder: '搜索标题或正文',
        query,
        onChange: next => { setQuery(next); setPage(0) },
        selectedOption: selected?.id === value ? toOption(selected) : undefined,
        footer: <Pagination className="article-picker-pagination" page={page} pageSize={30} total={result?.query === query ? result.total : 0} disabled={disabled} onPageChange={setPage} />
      }}
      options={items.map(toOption)}
    />
  </div>
}

function toOption(item: ArticleSummary) {
  return {
    value: item.id,
    label: item.reviewCandidateOf ? `[评审备选] ${item.title}` : item.title,
    hint: `${item.status === 'locked' ? '已锁定' : '草稿'} · 第 ${item.versionCount} 版 · ${formatTimedDate(item.updatedAt)} · ${item.id.slice(0, 8)}`
  }
}
