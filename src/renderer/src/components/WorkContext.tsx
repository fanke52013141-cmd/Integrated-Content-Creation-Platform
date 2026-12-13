import { X } from 'lucide-react'
import type { GenerationDomain, GenerationTask } from '../../../shared/contracts'
import type { RouteId } from './Layout'
import { ModalBase } from './ModalBase'
import { EmptyState } from './EmptyState'
import { formatDate, errorMessage } from '../lib'
import { useEffect, useState } from 'react'
import { CircleDashed, Clock3, ListTodo } from 'lucide-react'

export const DOMAIN_ROUTE: Record<GenerationDomain, RouteId> = {
  account: 'accounts',
  'hotspot-filter': 'hotspots',
  topics: 'topics',
  frameworks: 'frameworks',
  articles: 'articles',
  reviews: 'reviews',
  visuals: 'visuals',
  layouts: 'layouts'
}

const TASK_STATE: Record<GenerationTask['status'], { label: string; badge: string }> = {
  running: { label: '进行中', badge: 'neutral' },
  succeeded: { label: '已完成', badge: 'success' },
  partial: { label: '部分完成', badge: 'warning' },
  failed: { label: '失败', badge: 'danger' },
  cancelled: { label: '已取消', badge: 'neutral' },
  interrupted: { label: '中断', badge: 'warning' }
}

/** 任务中心：跨页面与重启后仍能看到生成任务真实结果，失败与部分完成不隐藏在页面局部状态里 */
export function TaskCenterDialog({ open, onClose, onNavigate }: { open: boolean; onClose(): void; onNavigate(route: RouteId, params?: Record<string, string>): void }): React.JSX.Element | null {
  const [tasks, setTasks] = useState<GenerationTask[]>([])
  const [error, setError] = useState('')

  const [expanded, setExpanded] = useState('')
  const [retrying, setRetrying] = useState('')
  const [retryError, setRetryError] = useState('')

  useEffect(() => {
    if (!open) { setExpanded(''); setRetryError(''); return }
    let alive = true
    let sequence = 0
    const load = (): void => {
      const ticket = ++sequence
      window.moliu.generation.list(40)
        .then(items => { if (alive && ticket === sequence) { setTasks(items); setError('') } })
        .catch((reason: unknown) => { if (alive && ticket === sequence) setError(errorMessage(reason)) })
    }
    load()
    const unsubscribe = window.moliu.generation.events(load)
    return () => { alive = false; unsubscribe() }
  }, [open])

  const retry = async (taskId: string, index: number): Promise<void> => {
    setRetrying(`${taskId}:${index}`)
    setRetryError('')
    try { await window.moliu.generation.retryCandidate({ taskId, index }) }
    catch (reason) { setRetryError(errorMessage(reason)) }
    finally { setRetrying('') }
  }

  const openResult = (task: GenerationTask, resultId?: string): void => {
    if (resultId && task.domain === 'topics') onNavigate('topics', { topicId: resultId })
    else if (resultId && task.domain === 'frameworks') onNavigate('articles', { frameworkId: resultId })
    else if (resultId && task.domain === 'articles') onNavigate('articles', { articleId: resultId })
    else if (task.articleId) onNavigate(DOMAIN_ROUTE[task.domain], { articleId: task.articleId })
    else onNavigate(DOMAIN_ROUTE[task.domain])
    onClose()
  }

  return (
    <ModalBase open={open} onClose={onClose} titleId="task-center-title" scrollBody className="task-center-dialog">
      <header><div><h2 id="task-center-title"><ListTodo size={17} aria-hidden="true" /> 生成任务</h2><p>查看 AI 生成进度和历史结果。失败时可查看原因，运行中可取消。</p></div><button className="icon-button" aria-label="关闭生成任务" onClick={onClose}><X size={20} /></button></header>
      {error && <p className="inline-alert" role="alert">{error}</p>}
      {tasks.length ? (
        <ul className="task-list">
          {tasks.map(task => {
            const state = task.recovered ? { label: '已补齐', badge: 'success' } : TASK_STATE[task.status]
            const items = task.candidates ?? []
            const running = task.status === 'running'
            const failed = !task.recovered && ['failed', 'partial', 'interrupted'].includes(task.status)
            const hasDetail = failed || task.recovered || items.length > 1 || (task.status === 'cancelled' && items.length > 0)
            const hasResult = !!task.articleId || !!task.resultIds?.length && ['topics', 'frameworks', 'articles'].includes(task.domain)
            const opened = expanded === task.id
            const completed = items.filter(item => item.completed).length
            const detail = task.recovered
              ? `原任务${TASK_STATE[task.status].label}，现已完成 ${completed}/${items.length} 项`
              : task.status === 'interrupted' ? `应用退出时中断${items.length ? `，已保留 ${completed}/${items.length} 项` : ''}`
              : task.status === 'partial' && items.length ? `已完成 ${completed}/${items.length} 项` : task.detail
            const original = task.retryOf && tasks.find(item => item.id === task.retryOf?.taskId)
            return (
              <li key={task.id} className="task-item" id={`task-${task.id}`}>
                <span className="task-item-main">
                  <strong>{task.label}</strong>
                  <small><Clock3 size={12} /> {formatDate(task.finishedAt ?? task.startedAt)}</small>
                  {original && <button className="text-button" onClick={() => {
                    setExpanded(original.id)
                    setRetryError('')
                    document.getElementById(`task-${original.id}`)?.scrollIntoView({ block: 'nearest' })
                  }}>查看原任务</button>}
                </span>
                <span className="task-item-detail" title={task.detail}>{detail}</span>
                <span className={`badge ${state.badge}`}>{state.label}</span>
                <span className="task-item-actions">
                  {running && <button className="button ghost compact" onClick={() => void window.moliu.generation.cancel(task.domain).catch(reason => setError(errorMessage(reason)))}>取消任务</button>}
                  {hasDetail && <button className="button ghost compact" aria-expanded={opened}
                    aria-label={failed && !opened ? '查看结果与失败原因' : undefined}
                    onClick={() => { setExpanded(opened ? '' : task.id); setRetryError('') }}>
                    {opened ? '收起' : failed ? '查看原因' : '逐项查看'}
                  </button>}
                  {!failed && hasResult && <button className="button ghost compact" onClick={() => openResult(task, task.resultIds?.[0])}>打开结果</button>}
                  {!hasDetail && !hasResult && <button className="button ghost compact" onClick={() => { onNavigate(DOMAIN_ROUTE[task.domain]); onClose() }}>前往模块</button>}
                </span>
                {opened && <div className="task-candidates">
                  {items.length ? items.map(item => (
                    <div key={item.index} className="task-candidate">
                      <div>
                        <strong>第 {item.index} 项 · {item.label}</strong>
                        <small>{item.completed
                          ? `${item.resultId ? '已完成' : '结果已删除'}${item.message ? `（原失败原因：${item.message}）` : ''}`
                          : item.message || (running ? '生成中' : task.status === 'cancelled' ? '已取消，未生成结果' : task.detail || '任务中断，未生成结果')}</small>
                      </div>
                      {item.resultId && <button className="button ghost compact" onClick={() => openResult(task, item.resultId)}>打开结果</button>}
                      {!item.completed && !running && <button className="button secondary compact" disabled={!!retrying || tasks.some(other => other.status === 'running' && other.domain === task.domain)}
                        onClick={() => void retry(task.id, item.index)}>
                        {retrying === `${task.id}:${item.index}` ? '补生成中…' : '仅重试此条'}
                      </button>}
                    </div>
                  )) : <div className="task-candidate">
                    <div>{task.detail || '未产生可打开的结果。'}{!original && !hasResult && ' 此记录没有可补跑的候选，请回到原模块检查。'}</div>
                    {hasResult ? <button className="button ghost compact" onClick={() => openResult(task, task.resultIds?.[0])}>打开结果</button>
                      : <button className="button ghost compact" onClick={() => { onNavigate(DOMAIN_ROUTE[task.domain]); onClose() }}>前往模块</button>}
                  </div>}
                  {retryError && <p className="inline-alert" role="alert">{retryError}</p>}
                </div>}
              </li>
            )
          })}
        </ul>
      ) : <EmptyState icon={CircleDashed} title="还没有生成任务" description="生成选题、框架或文章后，这里会留下每次运行的结果。" />}
      <footer><span className="micro-copy">显示最近 40 条生成记录。</span><button className="button secondary compact" onClick={onClose}>关闭</button></footer>
    </ModalBase>
  )
}
