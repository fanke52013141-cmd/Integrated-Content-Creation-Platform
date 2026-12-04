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

  useEffect(() => {
    if (!open) return
    let alive = true
    const load = (): void => {
      window.moliu.generation.list(40)
        .then((items) => { if (alive) { setTasks(items); setError('') } })
        .catch((reason: unknown) => { if (alive) setError(errorMessage(reason)) })
    }
    load()
    const unsubscribe = window.moliu.generation.events(load)
    return () => { alive = false; unsubscribe() }
  }, [open])

  return (
    <ModalBase open={open} onClose={onClose} titleId="task-center-title" scrollBody className="task-center-dialog">
      <header><div><h2 id="task-center-title"><ListTodo size={17} aria-hidden="true" /> 生成任务</h2><p>查看 AI 生成进度和历史结果。失败时可查看原因，运行中可取消。</p></div><button className="icon-button" aria-label="关闭生成任务" onClick={onClose}><X size={20} /></button></header>
      {error && <p className="inline-alert">{error}</p>}
      {tasks.length ? (
        <ul className="task-list">
          {tasks.map((task) => {
            const state = TASK_STATE[task.status]
            return (
              <li key={task.id} className="task-item">
                <span className="task-item-main">
                  <strong>{task.label}</strong>
                  <small><Clock3 size={12} /> {formatDate(task.finishedAt ?? task.startedAt)}</small>
                </span>
                <span className="task-item-detail" title={task.detail}>{task.detail}</span>
                <span className={`badge ${state.badge}`}>{state.label}</span>
                <span className="task-item-actions">
                {task.status === 'running' && <button className="button ghost compact" onClick={() => void window.moliu.generation.cancel(task.domain)}>取消任务</button>}
                <button className="button ghost compact" aria-label={task.status === 'failed' || task.status === 'partial' ? '查看结果与失败原因' : undefined} onClick={() => {
                  // 生成任务按域携带定位参数：文章带 articleId、框架带 frameworkId（进文章页）、选题带 topicId（直接展开该条），
                  // 让「打开结果」落在具体结果上，而不是只落到列表页
                  const target: Record<string, string> | undefined = task.articleId
                    ? { articleId: task.articleId }
                    : task.resultIds?.[0] && task.domain === 'frameworks'
                      ? { frameworkId: task.resultIds[0] }
                      : task.resultIds?.[0] && task.domain === 'topics'
                        ? { topicId: task.resultIds[0] }
                        : undefined
                  onNavigate(task.articleId ? DOMAIN_ROUTE[task.domain] : task.domain === 'frameworks' && target ? 'articles' : DOMAIN_ROUTE[task.domain], target); onClose()
                }}>{task.status === 'failed' || task.status === 'partial' ? '查看原因' : '打开结果'}</button>
                </span>
              </li>
            )
          })}
        </ul>
      ) : <EmptyState icon={CircleDashed} title="还没有生成任务" description="生成选题、框架或文章后，这里会留下每次运行的结果。" />}
      <footer><span className="micro-copy">保留最近 40 条生成记录。</span><button className="button secondary compact" onClick={onClose}>关闭</button></footer>
    </ModalBase>
  )
}
