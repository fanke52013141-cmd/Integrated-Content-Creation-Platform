import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check, CircleCheckBig, FileText, FileUp, MoreHorizontal, Plus, RotateCcw, UsersRound, Sparkles, X
} from 'lucide-react'
import type { ArticleSummary, ProviderSummary, ReviewRole, ReviewTask, ReviewTaskStatus } from '../../../shared/contracts'
import type { RouteId } from '../components/Layout'
import type { ToastState } from '../components/Toast'
import { ImportDialog } from '../components/ImportDialog'
import { PendingImport } from '../components/PendingImport'
import { ManualReviewProblemDialog } from '../components/ManualReviewProblemDialog'
import { ModalBase } from '../components/ModalBase'
import { useSelectedArticle } from '../hooks/useSelectedArticle'
import { ArticlePicker } from '../components/ArticlePicker'
import { Select } from '../components/Select'
import { PageHeader } from '../components/PageHeader'
import { EmptyState } from '../components/EmptyState'
import { StreamingPreview } from '../components/StreamingPreview'
import { useConfirm } from '../components/useConfirm'
import { useGenerationStream, isCancelError } from '../hooks/useGenerationStream'
import { availableModels, decodeModelTarget, encodeModelTarget, useModelTarget } from '../lib/models'
import { errorMessage, formatDate, markdownTitle, MISSING_MODEL_MESSAGE, NEED_ARTICLE_MESSAGE } from '../lib'
import { useReportWork } from '../active-work'
import { useWorkDraft } from '../hooks/useWorkDraft'
import { SavedVersionGate } from '../components/SavedVersionGate'
import { SourceBadge } from '../components/SourceBadge'
import { CandidateComparisonDialog, readCandidatePair, type CandidatePair } from '../components/CandidateComparisonDialog'
import { selectedReviewProblems } from '../../../shared/review-revision'
import { isReviewBaselineStale } from '../../../shared/creation-state'

interface ReviewsPageProps {
  providers: ProviderSummary[]
  onNavigate(route: RouteId, params?: Record<string, string>, options?: { replace: boolean }): void
  focusArticleId?: string
  compareCandidateId?: string
  showToast(toast: ToastState): void
}

const severityLabels: Record<string, { label: string; badge: string }> = {
  high: { label: '高', badge: 'danger' },
  medium: { label: '中', badge: 'warning' },
  low: { label: '低', badge: 'neutral' }
}

const statusLabels: Record<ReviewTaskStatus, string> = {
  running: '评审中',
  completed: '评审完成',
  partial: '部分角色失败',
  failed: '评审失败',
  applied: '已应用改稿'
}

/** 状态文案以「真实产出了多少角色」为准：残留的 running 与 failures 对不上时按中断/失败显示，绝不把失败报成成功 */
function reviewStatusOf(task: ReviewTask, live: boolean): { label: string; badge: string } {
  if (task.status === 'applied') return { label: statusLabels.applied, badge: 'success' }
  if (task.status === 'running') {
    return live ? { label: statusLabels.running, badge: 'primary' } : { label: '评审已中断', badge: 'danger' }
  }
  // 机器体检/手动添加的意见没有 roleId，不计入角色覆盖统计
  const effectiveOpinions = task.opinions.filter((opinion) => opinion.roleId && task.roleIds.includes(opinion.roleId)).length
  if (task.status === 'partial' && task.failures.some(f => f.recovery)) {
    return { label: '部分完成 · 有分段待补审', badge: 'warning' }
  }
  const failedUnits = Math.max(task.failures.length, task.roleIds.length - effectiveOpinions)
  if (task.roleIds.length > 0 && failedUnits >= task.roleIds.length) return { label: statusLabels.failed, badge: 'danger' }
  if (failedUnits > 0) return { label: `部分完成 · ${failedUnits} 个角色失败`, badge: 'warning' }
  if (task.status === 'partial') return { label: statusLabels.partial, badge: 'warning' }
  if (task.status === 'failed') return { label: statusLabels.failed, badge: 'danger' }
  return { label: statusLabels.completed, badge: 'success' }
}

export function ReviewsPage({ providers, onNavigate, focusArticleId, compareCandidateId, showToast }: ReviewsPageProps): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const stream = useGenerationStream('reviews')
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [roles, setRoles] = useState<ReviewRole[]>([])
  const [tasks, setTasks] = useState<ReviewTask[]>([])
  const [articleId, setArticleId] = useState('')
  const [selectedRoles, setSelectedRoles] = useState<Set<string>>(new Set())
    // 评审页面级模型独立记忆：不再跟随其它环节的「最后使用」；角色仍可单独绑定
  const [modelTarget, setModelTarget] = useModelTarget(availableModels(providers), 'moliu:stage-model:review')
  const [roleDialogOpen, setRoleDialogOpen] = useState(false)
  const [manualTarget, setManualTarget] = useState<{ articleId: string; articleVersionId: string; taskId?: string }>()
  const [importOpen, setImportOpen] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [reviewRunning, setReviewRunning] = useState(false)
  const [comparison, setComparison] = useState<{ pair: CandidatePair; task: ReviewTask }>()
  const [changingSelection, setChangingSelection] = useState(false)
  const [revising, setRevising] = useState(false)
  const currentArticle = useRef('')
  const listSequence = useRef(0)
  useEffect(() => {
    currentArticle.current = articleId
    return () => { currentArticle.current = ''; listSequence.current++ }
  }, [articleId])

  const models = useMemo(() => availableModels(providers), [providers])
  const { article: selectedArticle, error: selectionError } = useSelectedArticle(articleId, articles)
  const articleTasks = useMemo(
    () => tasks.filter((task) => task.articleId === articleId),
    [tasks, articleId]
  )
  const comparedTask = comparison && articleTasks.find(task => task.id === comparison.task.id)
  const origin = selectedArticle?.reviewCandidateOf
  const workDraft = useWorkDraft(selectedArticle?.id ?? '', selectedArticle?.rawMarkdown ?? '', selectedArticle?.currentVersionId ?? '')
  const needsSavedVersion = workDraft.dirty || workDraft.status !== 'saved'
  useReportWork(selectedArticle ? {
    articleId: selectedArticle.id,
    title: markdownTitle(selectedArticle.rawMarkdown),
    accountId: selectedArticle.accountId,
    versionCount: selectedArticle.versionCount,
    status: selectedArticle.status, savedMarkdown: selectedArticle.rawMarkdown, currentVersionId: selectedArticle.currentVersionId
  } : {}, 'reviews')

  const refresh = async (): Promise<void> => {
    const [nextArticles, nextRoles] = await Promise.all([window.moliu.articles.listSummaries({ limit: 30 }).then(result => result.items), window.moliu.reviews.listRoles()])
    setArticles(nextArticles)
    setRoles(nextRoles)
    setArticleId((current) => {
      if (current) return current
      if (focusArticleId) return focusArticleId
      const originals = nextArticles.filter(article => !article.reviewCandidateOf)
      return originals.find(article => article.status === 'locked')?.id ?? originals[0]?.id ??
        nextArticles[0]?.reviewCandidateOf?.articleId ?? ''
    })
  }

  const refreshTasks = async (article = articleId): Promise<void> => {
    if (!article) return
    if (article !== currentArticle.current) return
    const sequence = ++listSequence.current
    const latest = await window.moliu.reviews.listTasks(article)
    if (sequence === listSequence.current && article === currentArticle.current) setTasks(latest)
  }

  const refreshRunning = async (): Promise<void> => {
    const history = await window.moliu.generation.list(20)
    setReviewRunning(history.some((item) => item.domain === 'reviews' && item.status === 'running'))
  }

  useEffect(() => { void refresh().catch((error) => showToast({ type: 'error', message: errorMessage(error) })) }, [focusArticleId])
  useEffect(() => { if (focusArticleId) setArticleId(focusArticleId) }, [focusArticleId])
  useEffect(() => {
    void Promise.all([refreshTasks(), refreshRunning()]).catch((error) => showToast({ type: 'error', message: errorMessage(error) }))
  }, [articleId, stream.active])

  const runReview = async (roleIds: string[], article = articleId, retryTaskId?: string): Promise<void> => {
    const target = availableModelTarget(modelTarget)
    if (!article || !roleIds.length) return
    // 缺模型时不再静默返回：按钮点了没反应比报错更困惑
    if (!target) {
      showToast({ type: 'warning', message: MISSING_MODEL_MESSAGE })
      return
    }
    try {
      const result = await stream.run(() => window.moliu.reviews.start({
        articleId: article,
        roleIds,
        retryTaskId,
        fallbackProviderId: target.providerId,
        fallbackModel: target.modelId
      }))
      await Promise.all([refreshTasks(article), refreshRunning()])
      if (stream.isCancelled()) {
        showToast({ type: 'info', message: '已取消本次评审，已完成的部分仍可查看' })
      } else if (result.task.status === 'failed') {
        showToast({ type: 'error', message: result.failed[0]?.message || '评审未完成，请查看失败原因' })
      } else if (result.producedRoleIds?.length === 0) {
        showToast({ type: 'error', message: '本次补审未取得新结果，原意见仍保留。请查看未完成原因。' })
      } else if (result.task.status === 'partial') {
        showToast({ type: 'warning', message: '部分意见已保留，未完成的内容可在原任务补审' })
      } else {
        showToast({ type: 'success', message: '评审完成' })
      }
    } catch (error) {
      await refreshTasks(article).catch((reloadError) => showToast({ type: 'error', message: `评审结果刷新失败：${errorMessage(reloadError)}` }))
      showToast(isCancelError(error) ? { type: 'info', message: '已取消本次评审' } : { type: 'error', message: errorMessage(error) })
    } finally {
      await refreshRunning().catch((ledgerError) => showToast({ type: 'error', message: `任务状态刷新失败：${errorMessage(ledgerError)}` }))
    }
  }

  const start = async (): Promise<void> => {
    await runReview([...selectedRoles])
  }

  const retryFailed = async (task: ReviewTask): Promise<void> => {
    const failures = task.failures
    const deleted = failures.filter((item) => item.roleId && !roles.some((role) => role.id === item.roleId))
    if (deleted.length) {
      showToast({ type: 'error', message: `失败角色「${deleted.map((item) => item.roleName || '已删除角色').join('、')}」已被删除，无法只重跑失败项，请重新勾选角色后完整评审` })
      return
    }
    const roleIds = [...new Set(failures.map((item) => item.roleId).filter(Boolean))]
    if (!roleIds.length) {
      showToast({ type: 'error', message: '这次评审没有记录到失败的具体角色，请重新勾选角色后完整评审' })
      return
    }
    setRetrying(true)
    try {
      await runReview(roleIds, task.articleId, task.id)
    } finally {
      setRetrying(false)
    }
  }

  const compare = async (task: ReviewTask, candidateId: string): Promise<void> => {
    try {
      const pair = await readCandidatePair(task.articleId, candidateId)
      if (currentArticle.current === task.articleId) setComparison({ pair, task })
      else showToast({ type: 'info', message: '备选稿已保留，可回原文评审页继续对比。' })
    } catch (error) {
      showToast({ type: 'error', message: `未能打开对比：${errorMessage(error)}` })
    }
  }

  // 从文章库或发布预览返回时，只打开确实归属当前原文的那份备选。
  const linkedTask = compareCandidateId && articleId === focusArticleId
    ? articleTasks.find(task => task.candidateIds?.includes(compareCandidateId)) : undefined
  useEffect(() => {
    if (!linkedTask || !compareCandidateId) return
    onNavigate('reviews', { articleId: linkedTask.articleId }, { replace: true })
    void compare(linkedTask, compareCandidateId)
  }, [linkedTask, compareCandidateId])

  const apply = async (task: ReviewTask): Promise<void> => {
    const chosen = selectedReviewProblems(task)
    if (!chosen.length || changingSelection || needsSavedVersion || task.articleId !== selectedArticle?.id ||
        isReviewBaselineStale(task, selectedArticle)) return
    const target = availableModelTarget(modelTarget)
    if (!target) {
      showToast({ type: 'warning', message: MISSING_MODEL_MESSAGE })
      return
    }
    if (!(await confirm({
      title: task.status === 'partial' ? '仅根据已完成部分生成备选稿？' : '生成评审备选稿？',
      message: `仅按所选 ${chosen.length} 条意见修改第 ${task.articleVersionNumber} 版。核对差异并采纳后，才会保存为原文章的新版本。`,
      confirmLabel: '生成备选稿'
    }))) return
    setRevising(true)
    try {
      const article = await stream.run(() => window.moliu.reviews.apply(task.id, target.providerId, target.modelId, chosen.map(problem => problem.id)))
      await compare(task, article.id)
    } catch (error) {
      showToast(isCancelError(error) ? { type: 'info', message: '已取消改稿' } : { type: 'error', message: errorMessage(error) })
    } finally {
      setRevising(false)
      if (currentArticle.current === task.articleId) {
        await Promise.all([refreshTasks(task.articleId), refreshRunning(), refresh()])
          .catch(reason => showToast({ type: 'error', message: `刷新评审失败：${errorMessage(reason)}` }))
      }
    }
  }

  function canAppendProblem(task: ReviewTask): boolean {
    return task.articleId === selectedArticle?.id && task.articleVersionId === selectedArticle.currentVersionId &&
      (task.status === 'completed' || task.status === 'partial' || (task.status === 'running' && !task.roleIds.length))
  }

  function openManualProblem(task = articleTasks.find(canAppendProblem)): void {
    if (!selectedArticle || needsSavedVersion || (task && !canAppendProblem(task))) return
    setManualTarget({ articleId: selectedArticle.id, articleVersionId: selectedArticle.currentVersionId, taskId: task?.id })
  }

  const toggleRole = (roleId: string, checked: boolean): void => {
    setSelectedRoles((current) => {
      const next = new Set(current)
      checked ? next.add(roleId) : next.delete(roleId)
      return next
    })
  }

  /** 角色集导出/导入（PRD §5.1：备份与跨机迁移） */
  const exportRoles = async (): Promise<void> => {
    try {
      const result = await window.moliu.reviews.exportRoles()
      showToast(result.path
        ? { type: 'success', message: `已导出 ${result.count} 个评审角色到 ${result.path}` }
        : { type: 'info', message: '已取消导出' })
    } catch (error) {
      showToast({ type: 'error', message: `导出失败：${errorMessage(error)}` })
    }
  }

  const importRoles = async (): Promise<void> => {
    try {
      const result = await window.moliu.reviews.importRoles()
      if (result.canceled) return showToast({ type: 'info', message: '已取消导入' })
      await refresh()
      showToast({ type: 'success', message: `已导入 ${result.imported} 个评审角色${result.renamed ? `（其中 ${result.renamed} 个与现有角色同名，已加「（导入）」后缀并排保留）` : ''}` })
    } catch (error) {
      showToast({ type: 'error', message: `导入失败：${errorMessage(error)}` })
    }
  }

  const allAdoptedCount = (task: ReviewTask): number => task.opinions.reduce((sum, opinion) => sum + opinion.problems.filter((problem) => problem.adopted).length, 0)
  const highSeverityCount = (task: ReviewTask): number => task.opinions.reduce((sum, opinion) => sum + opinion.problems.filter((problem) => problem.severity === 'high').length, 0)
  const allProblemsCount = (task: ReviewTask): number => task.opinions.reduce((sum, opinion) => sum + opinion.problems.length, 0)

  const setTaskAdopted = async (task: ReviewTask, adopted: boolean): Promise<void> => {
    setChangingSelection(true)
    try {
      await window.moliu.reviews.setProblemsAdopted(task.id, adopted)
      await refreshTasks(task.articleId)
      showToast({ type: 'success', message: adopted ? '已全部选择，原文未改动' : '已全部忽略，改稿时不会带上这些意见' })
    } catch (error) {
      await refreshTasks(task.articleId).catch((reloadError) => showToast({ type: 'error', message: `评审结果刷新失败：${errorMessage(reloadError)}` }))
      showToast({ type: 'error', message: `批量操作未生效：${errorMessage(error)}` })
    } finally { setChangingSelection(false) }
  }

  return <div className="page reviews-page">
    <PageHeader
      title="内容评审"
      actions={<div className="page-intro-actions">
        <PendingImport stage="review" onCompleted={({ articleId }) => {
          setArticleId(articleId)
          void refresh().then(() => refreshTasks(articleId)).catch(error => showToast({ type: 'error', message: errorMessage(error) }))
        }} />
        <button className="button secondary" onClick={() => setRoleDialogOpen(true)}><UsersRound size={16} aria-hidden="true" />评审角色</button>
        <button className="button secondary" disabled={!selectedArticle || Boolean(origin) || needsSavedVersion} onClick={() => openManualProblem()} title={!selectedArticle ? '先选择一篇文章' : origin ? '请到原文添加评审意见' : needsSavedVersion ? '请先保存正文' : undefined}><Plus size={16} />手动加问题</button>
        <details className="review-more-actions" onBlur={(event) => { const next = event.relatedTarget as HTMLElement | null; if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false }} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
          <summary className="button secondary" aria-label="更多评审操作"><MoreHorizontal size={16} /></summary>
          <div>
            <button className="button ghost" disabled={!selectedArticle || Boolean(origin)} onClick={() => setImportOpen(true)} title={selectedArticle ? undefined : '先选择一篇文章'}><FileUp size={16} />导入评审</button>
            <button className="button ghost" disabled={!roles.length} onClick={() => void exportRoles()} title={!roles.length ? '还没有评审角色' : '导出全部角色为 JSON，可跨机导入'}>导出角色</button>
            <button className="button ghost" onClick={() => void importRoles()} title="导入角色集 JSON，同名角色并排保留">导入角色</button>
          </div>
        </details>
        {stream.active ? (
          <button className="button danger" onClick={stream.cancel}><X size={16} />{revising ? '取消改稿' : '取消评审'}</button>
        ) : (
          <button
            className="button primary"
            disabled={!selectedArticle || Boolean(origin) || !selectedRoles.size || retrying || needsSavedVersion}
            onClick={() => void start()}
            title={!selectedArticle ? '先选择一篇文章' : origin ? '请先回原文对比备选稿' : !selectedRoles.size ? '请先勾选至少一个评审角色' : undefined}
          >
            <Sparkles size={16} />{retrying ? '重跑失败角色中…' : '开始评审'}
          </button>
        )}
      </div>}
    />
    {selectionError && <p className="inline-alert" role="alert">{selectionError}</p>}
    <SavedVersionGate article={selectedArticle} onSaved={refresh} onNavigate={onNavigate} />

    {!articles.length ? (
      <EmptyState
        icon={FileText}
        title="还没有可评审的文章"
        description={NEED_ARTICLE_MESSAGE}
        actionLabel="去文章创作"
        onAction={() => onNavigate('articles')}
      />
    ) : (
      <div className="review-studio page-workspace">
        <section className="review-composer">
          <h2>评审配置</h2>
          <label className="field"><span>文章</span>
            <ArticlePicker value={articleId} onChange={setArticleId} />
          </label>
          <label className="field"><span>模型<em>角色未指定时使用</em></span>
            <Select value={modelTarget} onChange={setModelTarget} ariaLabel="模型" options={models.map(({ provider, model }) => ({ value: encodeModelTarget(provider.id, model.modelId), label: model.displayName, hint: provider.displayName }))} />
          </label>
          <div className="review-role-options">
            <span className="review-role-title">评审角色<span className="field-required-mark">必选</span></span>
            {roles.length ? roles.map((role) => (
              <label key={role.id} className={selectedRoles.has(role.id) ? 'selected' : ''}>
                <input type="checkbox" name="roleId" autoComplete="off" checked={selectedRoles.has(role.id)} onChange={(event) => toggleRole(role.id, event.target.checked)} />
                {role.name}
              </label>
            )) : <button className="text-button" onClick={() => setRoleDialogOpen(true)}>+ 创建第一个评审角色</button>}
          </div>
          <small className="review-budget-hint">长稿超出模型限制时，每个角色最多补审两段，可能产生额外用量。</small>
        </section>

        <section className="review-output" aria-labelledby="review-output-title">
        <header className={articleTasks.length ? 'visually-hidden' : undefined}><h2 id="review-output-title">评审结果</h2></header>
        {stream.active && <StreamingPreview progress={stream.progress} content={stream.content} label={revising ? '正在生成备选稿…' : '正在评审…'} />}

        {origin && <div className="review-direct-preview">
          <span>这是独立的备选稿。先回原文对比，采纳后再评审或发布。</span>
          <button className="button secondary compact" disabled={stream.active}
            onClick={() => onNavigate('reviews', { articleId: origin.articleId, compareCandidateId: articleId })}>回原文对比</button>
        </div>}
        {selectedArticle && !origin && articleTasks.length > 0 && <div className="review-direct-preview">
          <span>原文 V{selectedArticle.versionCount} · 勾选只影响改稿，不会直接修改正文。</span>
          {selectedArticle.status === 'locked' && <button className="button ghost compact" disabled={stream.active || needsSavedVersion}
            onClick={() => onNavigate('visuals', { articleId: selectedArticle.id })}>去配图</button>}
          <button className="button secondary compact" disabled={stream.active || needsSavedVersion}
            onClick={() => onNavigate('publishing', { articleId: selectedArticle.id })}>无需改，预览发布</button>
        </div>}

        <section className="review-results">
          {!origin && !articleTasks.length && !stream.active ? (
            <EmptyState
              icon={CircleCheckBig}
              title="这篇文章还没有评审记录"
              description="勾选角色后点击「开始评审」。"
            />
          ) : articleTasks.map((task) => {
            const status = reviewStatusOf(task, reviewRunning)
            const selectedCount = allAdoptedCount(task)
            const editable = !origin && canAppendProblem(task) && !needsSavedVersion
            const blocked = stream.active || changingSelection
            const candidateIds = task.candidateIds ?? []
            const historical = isReviewBaselineStale(task, selectedArticle) && task.status !== 'applied'
            const completedRoles = new Set(task.opinions.filter(op => op.roleId && task.roleIds.includes(op.roleId) && !task.failures.some(failure => failure.roleId === op.roleId)).map(op => op.roleId)).size
            const canRetry = !origin && selectedArticle?.id === task.articleId && task.articleVersionId === selectedArticle.currentVersionId &&
              ['failed', 'partial'].includes(task.status) && task.failures.some(failure => failure.roleId)
            return <article className="review-task" data-review-task-id={task.id} key={task.id}>
              <header className="review-task-head">
                <div>
                  <strong>{markdownTitle(selectedArticle?.rawMarkdown ?? '')}</strong>
                  {(!historical || status.label !== statusLabels.completed) && <span className={`badge ${status.badge}`}>{status.label}</span>}
                  <SourceBadge source={task.importSource} />
                  {historical && (
                    <span className="badge warning">基线已过期 · 第 {task.articleVersionNumber} 版只读</span>
                  )}
                  <small>{formatDate(task.createdAt)} · 基于第 {task.articleVersionNumber} 版
                    {task.roleIds.length > 0 && ` · ${completedRoles}/${task.roleIds.length} 个角色已完成`}
                    {' · '}已选 {selectedCount}/{allProblemsCount(task)} 条{highSeverityCount(task) > 0 ? ` · 高严重度 ${highSeverityCount(task)} 条` : ''}
                  </small>
                  {task.failures.length > 0 && (
                    <small className="review-task-failures">未完成：{task.failures.map((item) => `${item.roleName || '未知角色'} · ${item.message}`).join('；')}</small>
                  )}
                </div>
                {canRetry && (
                  <button className="button secondary compact" disabled={blocked || reviewRunning || retrying || needsSavedVersion} onClick={() => void retryFailed(task)}>
                    <RotateCcw size={16} />{retrying ? '补审中…' : task.failures.some(f => f.recovery) ? '仅补审未完成部分' : `只重跑失败的 ${task.failures.length} 个角色`}
                  </button>
                )}
                {editable && (
                  <details className="review-more-actions review-task-more" onBlur={(event) => { const next = event.relatedTarget as HTMLElement | null; if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false }} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
                    <summary className="button secondary compact" aria-label="更多本次评审操作"><MoreHorizontal size={16} /></summary>
                    <div>
                      <button className="button ghost compact" onClick={() => openManualProblem(task)}><Plus size={16} />手动加问题</button>
                      {allProblemsCount(task) > 0 && <button className="button ghost compact" disabled={blocked || selectedCount === 0} onClick={() => void setTaskAdopted(task, false)}>全部忽略</button>}
                    </div>
                  </details>
                )}
                {editable && allProblemsCount(task) > 0 && (
                  <button className="button secondary compact" disabled={blocked || selectedCount === allProblemsCount(task)} onClick={() => void setTaskAdopted(task, true)}>
                    全部选择
                  </button>
                )}
              </header>
              <div className="review-revision-actions">
                {candidateIds.length > 0 && <button className="button secondary compact" disabled={blocked}
                  onClick={() => void compare(task, candidateIds[0])}>继续对比</button>}
                {candidateIds.length > 1 && <details className="review-more-actions">
                  <summary className="button ghost compact">历史备选稿 · {candidateIds.length - 1}</summary>
                  <div>{candidateIds.slice(1).map((id, index) => <button key={id} className="button ghost compact"
                    disabled={blocked} onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); void compare(task, id) }}>
                    对比第 {candidateIds.length - index - 1} 份备选稿</button>)}</div>
                </details>}
                {selectedArticle && task.status !== 'running' && <button className="button secondary compact"
                  disabled={blocked} onClick={() => onNavigate('articles', { articleId: task.articleId, reviewTaskId: task.id })}>
                  对照意见手动改
                </button>}
                {task.status !== 'applied' && <button className="button primary compact" onClick={() => void apply(task)}
                  disabled={!editable || blocked || !selectedCount || task.status === 'running'}
                  title={historical ? '旧意见仅供参考，请对当前版本重新评审' : task.status === 'failed' ? '评审失败，请先重跑失败角色'
                    : task.status === 'running' ? '评审进行中，请等待完成' : !selectedCount ? '至少勾选一条意见，或直接手动修改' : undefined}>
                  <Check size={16} />按所选 {selectedCount} 条改稿
                </button>}
              </div>
              {task.opinions.map((opinion) => (
                <div className="review-opinion" key={opinion.id}>
                  <h3>{opinion.roleName}{!opinion.extractionMatched && <span className="badge warning">解析未命中，仅保留原文</span>}</h3>
                  {!opinion.extractionMatched && <p className="micro-copy">模型未按约定输出可解析的评审区块，以下内容是整段回复的兜底，不能当作已核对的结论。</p>}
                  {opinion.overallSuggestion && <p className="review-overall">{opinion.overallSuggestion}</p>}
                  {opinion.problems.length ? opinion.problems.map((problem) => (
                    <label className={`review-problem ${problem.adopted ? 'adopted' : ''}`} key={problem.id}>
                      <input type="checkbox" name="problemAdopted" autoComplete="off" disabled={!editable || blocked} checked={problem.adopted} onChange={async (event) => {
                        const adopted = event.target.checked
                        setChangingSelection(true)
                        try {
                          await window.moliu.reviews.updateProblem({ ...problem, adopted })
                          await refreshTasks(task.articleId)
                          showToast({ type: 'success', message: adopted ? '已选择，改稿时会带上这条' : '已取消选择' })
                        } catch (error) {
                          await refreshTasks(task.articleId).catch((reloadError) => showToast({ type: 'error', message: `评审结果刷新失败：${errorMessage(reloadError)}` }))
                          showToast({ type: 'error', message: `${adopted ? '选择' : '取消选择'}未生效：${errorMessage(error)}` })
                        } finally { setChangingSelection(false) }
                      }} />
                      <div className="review-problem-body">
                        <div className="review-problem-meta">
                          <span className={`badge ${severityLabels[problem.severity]?.badge ?? 'neutral'}`}>{problem.position || '全文'} · {severityLabels[problem.severity]?.label ?? problem.severity}严重度</span>
                          {problem.isManual && <span className="badge neutral">手动添加</span>}
                        </div>
                        <strong>{problem.issue}</strong>
                        <small>建议：{problem.suggestion}</small>
                        {problem.reviewKind === 'fact' && <small>事实意见 · {problem.evidence?.status === 'source-matched' ? '依据摘录与本地素材匹配，仍需人工判断' : '缺少可核对的出处，待核查'}</small>}
                        {problem.anchor && <small>原文：{problem.anchor}</small>}
                        {problem.evidence?.excerpt && <small>依据「{problem.evidence.title}」：{problem.evidence.excerpt}</small>}
                        {problem.evidence?.sourceUrl && <small>来源：{problem.evidence.sourceUrl}</small>}
                      </div>
                    </label>
                  )) : <p className="micro-copy">该角色未提出具体问题。</p>}
                </div>
              ))}
            </article>
          })}
        </section>
        </section>
      </div>
    )}

    {comparison && <CandidateComparisonDialog pair={comparison.pair} showToast={showToast}
      openArticle={id => onNavigate('articles', { articleId: id })}
      onClose={() => {
        setComparison(undefined)
        void Promise.all([refresh(), refreshTasks()]).catch(reason => showToast({ type: 'error', message: errorMessage(reason) }))
      }}
      onRetry={comparedTask && canAppendProblem(comparedTask) && allAdoptedCount(comparedTask) && !needsSavedVersion
        ? () => void apply(comparedTask) : undefined}
      onAdopted={saved => {
        setComparison(undefined)
        showToast({ type: 'success', message: `已采纳为原文章第 ${saved.versionCount} 版，旧版可在版本历史中查看` })
        onNavigate('articles', { articleId: saved.id })
      }} />}
    {roleDialogOpen && <RoleDialog roles={roles} providers={providers} onClose={() => setRoleDialogOpen(false)} onSaved={async () => { setRoleDialogOpen(false); await refresh() }} showToast={showToast} />}
    {manualTarget && manualTarget.articleId === articleId && (
      <ManualReviewProblemDialog
        target={manualTarget}
        onClose={() => setManualTarget(undefined)}
        onSaved={() => refreshTasks(manualTarget.articleId)}
        showToast={showToast}
      />
    )}
    <ImportDialog
      open={importOpen}
      kind="review"
      reviewVersions={selectedArticle?.versions}
      targetFields={['位置', '严重度', '问题', '建议']}
      associations={{ articleId: selectedArticle?.id }}
      onClose={() => setImportOpen(false)}
      onImported={() => { if (selectedArticle) void refreshTasks(selectedArticle.id) }}
      showToast={showToast}
    />
    {ConfirmPortal}
  </div>
}

/** 新建角色的引导模板（可全删重写，PRD §5.1） */
const ROLE_PROMPT_TEMPLATE = [
  '你是严格的内容评审员，只从一个维度评审文章并给出可执行的问题清单。',
  '例如（事实核查员）：核查文中数据、引述与事实性结论，标注无依据的部分。',
  '输出约定：仅输出一个 <评审意见> XML 块，每项问题用「位置：…｜严重程度：高/中/低｜问题：…｜建议：…」，最后给一句总体建议。'
].join('\n')

function RoleDialog({ roles, providers, onClose, onSaved, showToast }: { roles: ReviewRole[]; providers: ProviderSummary[]; onClose(): void; onSaved(): Promise<void>; showToast(toast: ToastState): void }): React.JSX.Element {
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState(ROLE_PROMPT_TEMPLATE)
  const [saving, setSaving] = useState(false)
  const [roleId, setRoleId] = useState('')
  const [modelTarget, setModelTarget] = useState('')
  const [extractionTag, setExtractionTag] = useState('评审意见')
  const [extractionOccurrence, setExtractionOccurrence] = useState<'first' | 'last'>('last')
  const models = availableModels(providers)
  const selectedRole = roles.find(role => role.id === roleId)
  const selectRole = (id: string): void => {
    const role = roles.find(item => item.id === id)
    setRoleId(id); setName(role?.name ?? ''); setPrompt(role?.systemPrompt ?? ROLE_PROMPT_TEMPLATE)
    setModelTarget(role?.providerId && role.model ? encodeModelTarget(role.providerId, role.model) : '')
    setExtractionTag(role?.extractionTag ?? '评审意见'); setExtractionOccurrence(role?.extractionOccurrence ?? 'last')
  }
  /** 上移/下移：交换相邻角色 sortOrder（PRD §5.1 排序；等价于拖拽且零依赖） */
  const moveRole = async (direction: -1 | 1): Promise<void> => {
    if (!selectedRole) return
    const index = roles.findIndex((role) => role.id === selectedRole.id)
    const other = roles[index + direction]
    if (!other) return
    setSaving(true)
    try {
      await window.moliu.reviews.saveRole({ ...selectedRole, sortOrder: other.sortOrder })
      await window.moliu.reviews.saveRole({ ...other, sortOrder: selectedRole.sortOrder })
      await onSaved()
    } catch (error) {
      showToast({ type: 'error', message: `调整顺序失败：${errorMessage(error)}` })
    } finally {
      setSaving(false)
    }
  }
  return (
    <ModalBase open onClose={onClose} titleId="role-dialog-title" scrollBody bare className="review-role-dialog">
      <header>
        <div>
          <h2 id="role-dialog-title">{selectedRole ? '编辑评审角色' : '新建评审角色'}</h2>
        </div>
        <button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button>
      </header>
      <div className="field"><span>管理角色</span>
        <div className="role-manage-row">
          <Select ariaLabel="管理评审角色" value={roleId} onChange={selectRole} options={[{value:'',label:'新建角色'},...roles.map(role=>({value:role.id,label:role.name}))]} />
          {selectedRole && (
            <span className="role-move-controls">
              <button className="button ghost compact" disabled={saving || roles[0]?.id === selectedRole.id} onClick={() => void moveRole(-1)} title="上移">↑</button>
              <button className="button ghost compact" disabled={saving || roles.at(-1)?.id === selectedRole.id} onClick={() => void moveRole(1)} title="下移">↓</button>
            </span>
          )}
        </div>
      </div>
      <label className="field"><span>名称</span><input name="roleName" autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：标题党猎人" /></label>
      <label className="field"><span>角色模型</span><Select ariaLabel="评审角色模型" value={modelTarget} onChange={setModelTarget} options={[{value:'',label:'沿用本次评审模型'},...models.map(({provider,model})=>({value:encodeModelTarget(provider.id,model.modelId),label:model.displayName,hint:provider.displayName})),...(modelTarget&&!models.some(({provider,model})=>encodeModelTarget(provider.id,model.modelId)===modelTarget)?[{value:modelTarget,label:'原模型已不可用，请重新选择'}]:[])]} /></label>
      <label className="field"><span>角色指令<em>下方模板可全删重写</em></span><textarea name="systemPrompt" autoComplete="off" rows={6} value={prompt} onChange={(event) => setPrompt(event.target.value)} /></label>
      <details className="role-extraction-rule">
        <summary>解析规则<span>模型输出用哪个标签块解析</span></summary>
        <div className="role-extraction-fields">
          <label className="field"><span>标签名</span><input name="extractionTag" autoComplete="off" value={extractionTag} onChange={(event) => setExtractionTag(event.target.value)} placeholder="评审意见" maxLength={50} /></label>
          <label className="field"><span>取第几块</span><Select ariaLabel="取第几块" value={extractionOccurrence} onChange={(value) => setExtractionOccurrence(value as 'first' | 'last')} options={[{value:'first',label:'第一个'},{value:'last',label:'最后一个'}]} /></label>
        </div>
        <p className="micro-copy">默认取输出中最后一个「评审意见」块，抗模型先写思考再写结论。仅当角色指令改用了别的输出标签时才需要调整。</p>
      </details>
      <footer>
        <span style={{ flex: 1 }} />
        <button className="button secondary" onClick={onClose}>取消</button>
        <button className="button primary" disabled={saving || !name.trim() || !prompt.trim() || !extractionTag.trim()} onClick={async () => {
          setSaving(true)
          try {
            const target = modelTarget ? decodeModelTarget(modelTarget) : null
            if (modelTarget && (!target || !models.some(({provider,model}) => provider.id === target.providerId && model.modelId === target.modelId))) throw new Error('请选择可用的角色模型')
            await window.moliu.reviews.saveRole({ id:selectedRole?.id, name, systemPrompt: prompt, providerId:target?.providerId, model:target?.modelId, extractionTag: extractionTag.trim() || '评审意见', extractionOccurrence, dimensions: selectedRole?.dimensions ?? [], sortOrder: selectedRole?.sortOrder ?? roles.length })
            await onSaved()
            showToast({ type: 'success', message: '角色已保存' })
          } catch (error) {
            showToast({ type: 'error', message: errorMessage(error) })
          } finally {
            setSaving(false)
          }
        }}><Plus size={16} />保存</button>
      </footer>
    </ModalBase>
  )
}

function availableModelTarget(target: string): { providerId: string; modelId: string } | null {
  try {
    const [providerId, modelId] = JSON.parse(target) as unknown[]
    return typeof providerId === 'string' && typeof modelId === 'string' ? { providerId, modelId } : null
  } catch {
    return null
  }
}
