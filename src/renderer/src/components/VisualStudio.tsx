import { useEffect, useRef, useState } from 'react'
import { Check, Plus, X } from 'lucide-react'
import type { Article, ProviderSummary, VisualAsset, ImageQuality, ImageResolution } from '../../../shared/contracts'
import type { ApplyVisualPreview, PictureBrief, VisualModelTarget, VisualPlan, VisualStyle, VisualStyleInput, VisualImageJob, VisualJobAction, VisualAssetState, VisualPlanDraft, StyleSampleTask, IndependentImageJob } from '../../../shared/visual-studio'
import { articleBlocks, pendingPictureJob, pictureSignature, pictureIncluded, visualJobSummary } from '../../../shared/visual-studio'
import { ArticlePicker } from './ArticlePicker'
import { ModalBase } from './ModalBase'
import { Select } from './Select'
import { Segmented } from './Segmented'
import { useConfirm } from './useConfirm'
import { availableModels, availableImageModels, decodeModelTarget, encodeModelTarget, useModelTarget, DEFAULT_IMAGE_MODEL_KEY, STUDIO_IMAGE_MODEL_KEY } from '../lib/models'
import { errorMessage, sanitizeHtml } from '../lib'
import { currentVisualApplication, type VisualApplication } from '../../../shared/visual-application'
import '../styles/visual-studio.css'

const api = () => window.moliu.visuals.studio
const newStyle = (): VisualStyleInput => ({ name: '', description: '', colors: '', medium: '', composition: '', avoid: '随机文字、水印、杂乱背景', references: [] })
const label = { cover: '公众号封面', header: '正文顶部图', inline: '正文配图', release: '发布图' }
// 批量生图的费用确认只在会话内可被跳过：应用重启后重新确认，避免静默扣费成为默认
let confirmedBatchKey = ''
const jobStatus = { queued: '排队中', running: '生成中', recovering: '续查中', completed: '已完成', failed: '失败', paused: '已暂停', unknown: '结果待核对', cancelled: '已取消' }
const actionLabel = { pause: '暂停', resume: '继续／续查', retry: '重试失败任务', 'check-result': '再查一次（不重新生图）', 'confirm-not-submitted': '核对后重试', cancel: '取消排队' }
function jobActions(job: VisualImageJob): VisualJobAction[] {
  switch (job.status) {
    case 'queued': return ['pause', 'cancel']
    case 'paused': return job.remoteTaskId ? ['resume'] : ['resume', 'cancel']
    case 'running':
    case 'recovering': return ['pause']
    case 'failed': return ['retry']
    case 'unknown': return job.remoteTaskId ? ['check-result', 'confirm-not-submitted'] : ['confirm-not-submitted']
    default: return []
  }
}

function target(value: string): VisualModelTarget {
  const decoded = decodeModelTarget(value)
  if (!decoded) throw new Error('请先选择模型')
  return { providerId: decoded.providerId, model: decoded.modelId }
}

export function VisualStudio({ article, articleId, importedPlanId, onArticleChange, providers, onApplied, onPreviewApplied, styleLibraryRequest }: {
  article: Article | null; articleId: string; onArticleChange(id: string): void
  importedPlanId?: string
  providers: ProviderSummary[]; onApplied(): Promise<void>; onPreviewApplied?(versionId: string): void; styleLibraryRequest?: number
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [styles, setStyles] = useState<VisualStyle[]>([]), [plans, setPlans] = useState<VisualPlan[]>([])
  const [plan, setPlan] = useState<VisualPlan | null>(null), [dirty, setDirty] = useState(false)
  const [assets, setAssets] = useState<VisualAsset[]>([])
  const [styleEdit, setStyleEdit] = useState<VisualStyleInput | null>(null)
  const [styleDirty, setStyleDirty] = useState(false), [defaultId, setDefaultId] = useState('')
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [count, setCount] = useState('auto'), [density, setDensity] = useState<'minimal'|'standard'|'rich'>('standard')
  const [cover, setCover] = useState(true), [header, setHeader] = useState(true)
  const [referenceMode, setReferenceMode] = useState<'image'|'text'>('image')
  // PRD-配图三件套：中→英翻译开关（默认关）与 30 天候选清理开关，均持久化在 localStorage
  const [translateToEnglish, setTranslateToEnglish] = useState(() => localStorage.getItem('moliu:studio-translate-en') === '1')
  const [autoPrune, setAutoPrune] = useState(() => localStorage.getItem('moliu:studio-auto-prune') === '1')
  // PRD §4.2「数量」：一次生成的候选张数，队列串行产出
  const [candidateCounts, setCandidateCounts] = useState<Record<string, number>>({})
  const candidateCount = (picture: PictureBrief) => candidateCounts[picture.id] ?? 1
  const [pendingPreview, setPreview] = useState<(VisualApplication & ApplyVisualPreview & { html: string }) | null>(null)
  const [lastApplied, setLastApplied] = useState<VisualApplication | null>(null)
  const preview = currentVisualApplication(pendingPreview, articleId, article, plan)
  const applied = dirty ? null : currentVisualApplication(lastApplied, articleId, article, plan)
  const [samples,setSamples]=useState<StyleSampleTask[]>([])
  const [history, setHistory] = useState<VisualStyle[]>([])
  const [jobs,setJobs] = useState<VisualImageJob[]>([]), [assetStates,setAssetStates] = useState<VisualAssetState[]>([])
  const [quality,setQuality] = useState<ImageQuality>('low'), [resolution,setResolution] = useState<ImageResolution>('1k')
  const [localPicker, setLocalPicker] = useState<{ picture: PictureBrief; items: IndependentImageJob[] } | null>(null)
  const [stage,setStage] = useState<'plan'|'style'|'images'|'apply'>('plan')
  const styleLibrary = useRef<HTMLDetailsElement>(null)
  const lastStyleLibraryRequest = useRef(0)
  useEffect(() => {
    if (!styleLibraryRequest || styleLibraryRequest === lastStyleLibraryRequest.current) return
    if (stage !== 'style') { setStage('style'); return }
    const library = styleLibrary.current
    if (!library) return
    lastStyleLibraryRequest.current = styleLibraryRequest
    library.open = true
    library.querySelector('summary')?.focus({preventScroll:true})
    library.scrollIntoView({block:'nearest'})
  }, [styleLibraryRequest, stage])

  const [draftStatus,setDraftStatus] = useState(''), [conflictDraft,setConflictDraft] = useState<VisualPlanDraft | null>(null)
  const draftVersions = useRef(new Map<string,number>()), draftChain = useRef<Promise<void>>(Promise.resolve())
  const pendingEdit = useRef<VisualPlan | null>(null), draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const viewPlanId=useRef('')
  const stop = useRef(false), loadSequence = useRef(0), operationActive = useRef(false)
  const lastRun = useRef<{ name: string; action: () => Promise<void> } | null>(null)
  const textModels = availableModels(providers)
  const imageModels = availableImageModels(providers)
  const [textTarget, setTextTarget] = useModelTarget(textModels, undefined, 'visual-studio.plan')
  const [promptTarget, setPromptTarget] = useModelTarget(textModels, 'moliu:visual-prompt-model', 'visual-studio.prompts')
  // 智能配图的生图默认独立于配图页：两个生图环节可以各用各的厂商，旧全局键仅作回落
  const [imageTarget, setImageTarget] = useModelTarget(imageModels, STUDIO_IMAGE_MODEL_KEY, undefined, [DEFAULT_IMAGE_MODEL_KEY])
  const run = async (name: string, action: () => Promise<void>, allowRetry = true): Promise<void> => {
    if (operationActive.current) return
    operationActive.current = true
    setBusy(name); setError(''); setNotice('')
    try {
      await action()
      lastRun.current = null
    } catch (e) {
      // 记住失败的操作，错误提示旁提供一键重试，用户不必找回原按钮
      lastRun.current = allowRetry ? { name, action } : null
      setError(errorMessage(e))
    } finally { setBusy(''); operationActive.current = false }
  }
  const persistDraft = (snapshot: VisualPlan) => {
    draftChain.current = draftChain.current.catch(()=>undefined).then(async()=>{
      const saved = await api().saveDraft({plan:snapshot,expectedRevision:draftVersions.current.get(snapshot.id) ?? 0})
      draftVersions.current.set(snapshot.id,saved.revision)
      setDraftStatus('编辑已自动暂存到本机，可在重启后恢复')
    }).catch(e=>{setDraftStatus(`自动暂存失败：${errorMessage(e)}；请保留当前窗口并检查草稿差异`);throw e})
    void draftChain.current.catch(()=>undefined)
    return draftChain.current
  }
  const refreshProgress = async (id: string) => {
    const [nextAssets,nextJobs,nextStates] = await Promise.all([window.moliu.visuals.listAssets(id),api().jobs(id),api().assetStates(id)])
    if(viewPlanId.current!==id)return
    setAssets(nextAssets);setJobs(nextJobs);setAssetStates(nextStates)
  }
  const reload = async (keepId?: string): Promise<void> => {
    const sequence = ++loadSequence.current
    const [nextStyles, nextPlans, defaultStyle] = await Promise.all([api().styles(), articleId ? api().plans(articleId) : [], article?.accountId ? api().defaultStyle(article.accountId) : null])
    if (sequence !== loadSequence.current) return
    setStyles(nextStyles); setPlans(nextPlans); setDefaultId(defaultStyle?.id ?? '')
    let cached: VisualPlan | null = null
    try { cached = JSON.parse(sessionStorage.getItem(`visual-studio-draft:${articleId}`) ?? 'null') } catch { /* storage unavailable */ }
    // 刷新正文会短暂清空文章。优先保留选中的方案，不能自动跳回最新的一份。
    let current: VisualPlan | null = nextPlans.find(p => p.id === (keepId ?? viewPlanId.current))
      ?? nextPlans.find(p => p.id === cached?.id) ?? nextPlans[0] ?? null
    const serverDraft = current ? await api().getDraft(current.id) : null
    if (sequence !== loadSequence.current) return
    if (serverDraft) draftVersions.current.set(serverDraft.planId,serverDraft.revision)
    if (serverDraft?.plan && serverDraft.baseRevision === current?.revision) cached = serverDraft.plan
    setConflictDraft(serverDraft?.plan && serverDraft.baseRevision !== current?.revision ? serverDraft : null)
    const recovered = Boolean(current && cached && cached.id === current.id && cached.revision === current.revision)
    if (recovered) { current = cached; setNotice('已恢复本地未保存的方案修改，请保存后继续') }
    else if (cached) setNotice('本地编辑对应的方案已更新，请重新检查方案；旧编辑仍保留在当前会话缓存中')
    viewPlanId.current=current?.id??''
    setPlan(current); setDirty(recovered); setPreview(null); setLocalPicker(null)
    if (current) await refreshProgress(current.id)
    else { setAssets([]);setJobs([]);setAssetStates([]) }
  }
  useEffect(() => {
    setNotice(''); setError(''); setPreview(null); lastRun.current = null
  }, [articleId])
  useEffect(() => { void reload().catch(e => setError(errorMessage(e))); return () => { loadSequence.current++ } }, [articleId, article?.accountId])
  // 开关开启时惰性清理超期未选用候选（PRD §7：定稿后 30 天自动清理，可开关；主进程侧只删未引用且未选中的）
  useEffect(() => {
    if (!autoPrune) return
    void api().pruneStale().then(({ removed }) => { if (removed > 0) { setNotice(`已清理 ${removed} 张超过 30 天未选用的候选图`); void reload().catch(() => undefined) } }).catch(() => undefined)
  }, [autoPrune, articleId])
  useEffect(()=>{
    if (!plan) return
    let alive=true
    const timer=setInterval(()=>{ if(alive) void refreshProgress(plan.id).catch(e=>setError(errorMessage(e))) },1000)
    return()=>{alive=false;clearInterval(timer)}
  },[plan?.id])
  useEffect(()=>()=>{if(draftTimer.current)clearTimeout(draftTimer.current);if(pendingEdit.current)void persistDraft(pendingEdit.current).catch(()=>undefined)},[])
  useEffect(()=>{if(!styleEdit)return;let alive=true;const load=()=>void api().samples().then(s=>{if(alive)setSamples(s)}).catch(e=>{if(alive)setError(errorMessage(e))});load();const timer=setInterval(load,1000);return()=>{alive=false;clearInterval(timer)}},[Boolean(styleEdit)])
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => { if (dirty || styleDirty) event.preventDefault() }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty, styleDirty])
  const canDiscard = async () => {
    if (!dirty) return true
    const accepted = await confirm({ title: '放弃未保存的方案修改？', message: '保存方案后可继续生成图片。', confirmLabel: '放弃修改' })
    if (accepted) {
      if(draftTimer.current)clearTimeout(draftTimer.current);pendingEdit.current=null
      await draftChain.current.catch(()=>undefined)
      const saved=plan ? await api().getDraft(plan.id) : null
      if(saved?.plan){await api().discardDraft(saved.planId,saved.revision);draftVersions.current.set(saved.planId,saved.revision+1)}
      try { sessionStorage.removeItem(`visual-studio-draft:${articleId}`) } catch { /* storage unavailable */ }
    }
    return accepted
  }
  const change = (next: VisualPlan) => {
    setPlan(next); setDirty(true); setPreview(null)
    pendingEdit.current=next
    if(draftTimer.current)clearTimeout(draftTimer.current)
    setDraftStatus('正在自动暂存…')
    draftTimer.current=setTimeout(()=>{const snapshot=pendingEdit.current;if(snapshot)void persistDraft(snapshot).catch(()=>undefined)},400)
    try { sessionStorage.setItem(`visual-studio-draft:${articleId}`, JSON.stringify(next)) } catch { setNotice('本地缓存不可用，请保存方案后再离开') }
  }
  useEffect(() => {
    if (!importedPlanId) return
    void run('载入外部方案', async () => {
      setPlans(await api().plans(articleId))
      if (await canDiscard()) { await reload(importedPlanId); setStage('plan') }
      else setNotice('外部方案已保存，可在方案列表中切换；当前编辑已保留')
    })
  }, [importedPlanId])
  const editPicture = (id: string, patch: Partial<PictureBrief>) => { if (plan) change({ ...plan, pictures: plan.pictures.map(p => p.id === id ? { ...p, ...patch } : p) }) }
  const save = async () => {
    if(!plan)return
    if(draftTimer.current)clearTimeout(draftTimer.current)
    await draftChain.current.catch(()=>undefined)
    await persistDraft(plan)
    const saved=await api().savePlan(plan,draftVersions.current.get(plan.id))
    const cleared=await api().getDraft(plan.id);if(cleared)draftVersions.current.set(plan.id,cleared.revision)
    pendingEdit.current=null;setPlan(saved);setPlans(list=>list.map(p=>p.id===saved.id?saved:p));setDirty(false);setConflictDraft(null);setDraftStatus('方案已保存')
    try{sessionStorage.removeItem(`visual-studio-draft:${articleId}`)}catch{/* optional cache */}
    setNotice('方案已保存');await refreshProgress(saved.id)
  }
  const generateCandidates = async (single?: PictureBrief) => {
    if (!plan) return
    const model = target(imageTarget)
    const missing = single ? [single] : plan.pictures.filter(p => pictureIncluded(p) && !assets.some(a =>
      a.slot === p.slot && a.kind === (p.kind === 'header' ? 'inline' : p.kind) &&
      (assetStates.find(s => s.assetId === a.id)?.status === 'current' || (a.source === 'imported' && p.selectedAssetId === a.id))
    ))
    const ready = missing.filter(p => pictureIncluded(p) && p.prompt.trim() && !(p.promptStale ?? plan.promptsStale))
    const todo = ready.filter(p => !pendingPictureJob(jobs, p.id))
    const skipped = [
      missing.length > ready.length && `${missing.length - ready.length} 个位置需先更新提示词`,
      ready.length > todo.length && `${ready.length - todo.length} 个位置已有未完成任务`
    ].filter(Boolean).join('，')
    if (!todo.length) {
      setNotice(skipped || '每个图片项已有符合当前方案的候选图，可单独重新生成')
      return
    }

    // 确认、计价和提交使用同一个快照，不能把图位数当作候选张数。
    const requests = todo.map(picture => ({ picture, count: candidateCount(picture) }))
    const total = requests.reduce((sum, request) => sum + request.count, 0)
    const price = imageModels.find(m => m.provider.id === model.providerId && m.model.modelId === model.model)?.model.pricePerImage
    const counts = requests.map(item => item.count)
    const batchKey = JSON.stringify([imageTarget, quality, resolution, referenceMode, price, counts])
    const quantity = counts.every(n => n === counts[0])
      ? `${todo.length} 个位置，每个位置 ${counts[0]} 张候选。`
      : `${todo.length} 个位置，依次生成 ${counts.join('、')} 张候选。`
    const estimate = price === undefined
      ? '当前模型未配置单张价格，无法估算费用。'
      : `按每张 $${price.toFixed(3)} 估算约 $${(price * total).toFixed(3)}，实际费用以供应商账单为准。`
    if ((single ? total > 1 : confirmedBatchKey !== batchKey) && !(await confirm({
      title: `生成 ${total} 张图片？`,
      message: `${quantity}${estimate}${skipped ? `本次跳过：${skipped}。` : ''}`,
      confirmLabel: '开始生成',
      ...(!single && {
        suppressLabel: '本次会话相同数量及模型配置不再提示',
        onSuppress: () => { confirmedBatchKey = batchKey }
      })
    }))) return

    const batchId = crypto.randomUUID()
    stop.current = false
    const failed: string[] = []
    let added = 0, rejected = 0, reused = 0
    for (const { picture, count } of requests) {
      if (stop.current) break
      setBusy(`添加候选图 ${added + rejected + reused}/${total}`)
      try {
        const style = picture.style ?? plan.style
        const receipt = await api().enqueue({
          ...model, batchId, planId: plan.id, pictureId: picture.id, expectedRevision: plan.revision,
          referenceMode: style?.references.length ? referenceMode : 'text', quality, resolution, count
        })
        added += receipt.addedCount
        reused += count - receipt.addedCount
      } catch (e) {
        rejected += count
        failed.push(`${picture.subject}（${count} 张）：${errorMessage(e)}`)
      }
    }
    const stopped = total - added - rejected - reused
    setNotice([
      `已加入后台队列 ${added}/${total} 张`, rejected && `入队失败 ${rejected} 张`,
      reused && `避免重复提交 ${reused} 张`, stopped && `停止添加 ${stopped} 张`, skipped
    ].filter(Boolean).join('，'))
    // 刷新失败不能变成再次整批付费生成的「重试」。
    try { await refreshProgress(plan.id) } catch (e) { failed.push(`请稍后刷新任务状态：${errorMessage(e)}`) }
    if (failed.length) setError(failed.join('；'))
  }
  const latestBatchId = jobs.at(-1)?.batchId
  const latestBatch = latestBatchId ? jobs.filter(job => job.batchId === latestBatchId) : jobs
  const controlJob = async (job: VisualImageJob, action: VisualJobAction) => {
    if (action === 'confirm-not-submitted' && !(await confirm({
      title: '已确认供应商没有可用生成结果？', message: '核对供应商后台确认无可用结果后再提交，再次提交可能产生费用。', confirmLabel: '已核对，重新提交'
    }))) return
    await api().controlJob({ id: job.id, action })
    if (plan) await refreshProgress(plan.id)
  }
  const closeStyle = async () => {
    if (styleDirty && !(await confirm({ title: '放弃未保存的风格？', message: '保存后可跨文章复用。', confirmLabel: '放弃修改' }))) return
    setStyleEdit(null); setStyleDirty(false)
  }
  const updateStyle = (patch: Partial<VisualStyleInput>) => { if (styleEdit) { setStyleEdit({ ...styleEdit, ...patch }); setStyleDirty(true) } }
  const blocks = articleBlocks(article?.rawMarkdown ?? '')
  const positionOptions = (picture: PictureBrief) => {
    const current = JSON.stringify(picture.anchor)
    const options = [{value:JSON.stringify({versionId:article?.currentVersionId,block:'',occurrence:0,placement:'top'}),label:'正文顶部'},
      ...blocks.flatMap((block, index) => /```|~~~/.test(block.text) ? [] : (['before','after'] as const).map(placement => ({
        value:JSON.stringify({versionId:article?.currentVersionId,block:block.text,occurrence:block.occurrence,placement}),
        label:`第 ${index+1} 段${placement === 'before' ? '前' : '后'} · ${block.text.slice(0,72)}`
      })))]
    if (!options.some(option => option.value === current)) options.unshift({
      value: current,
      label: picture.anchor.placement === 'top' ? '正文顶部（原位置）' : `原位置 · ${picture.anchor.block.slice(0,72)}`
    })
    return options
  }
  const includedCount = plan?.pictures.filter(pictureIncluded).length ?? 0
  const adoptedCount = plan?.pictures.filter(picture => pictureIncluded(picture) && picture.selectedAssetId).length ?? 0
  const readyCount = plan?.pictures.filter(p => pictureIncluded(p) && p.prompt.trim() && !(p.promptStale ?? plan.promptsStale)).length ?? 0
  const blockedPlan = !article ? '先从文章库选择一篇已保存的正文。' : !textTarget ? '先在模型配置中启用文本模型，或导入已有配图方案。' : ''
  const unavailable = Boolean(busy || dirty)
  const previewPlan = async (source: VisualPlan) => {
    if (!article || article.id !== articleId || source.articleId !== articleId) return
    const next = await api().preview(source.id)
    if (next.baseVersionId !== article.currentVersionId) {
      setPreview(null)
      await onApplied()
      setNotice('正文已变化，请重新预览插图位置。')
      return
    }
    const layout = await window.moliu.layouts.renderPreview({articleId, markdown:next.markdown, platform:'wechat'})
    setPreview({ ...next, articleId, planId: source.id, planRevision: source.revision, versionId: next.baseVersionId, html: layout.html })
  }
  const openApply = () => void run('预览配图', async () => {
    if (!plan) return
    setStage('apply')
    await previewPlan(plan)
  })
  const refreshAfterSave = async (message: string) => {
    // 写入已提交，列表刷新失败不能把“重试”指向写入动作。
    try { await onApplied(); setNotice(message) }
    catch { setNotice(message + '。列表刷新失败，请重新打开配图页核对。') }
  }
  const applyPreview = async () => {
    if (!preview) return
    const result = await api().apply({ planId: preview.planId, expectedRevision: preview.planRevision, baseVersionId: preview.baseVersionId })
    setLastApplied({ articleId: result.id, planId: preview.planId, planRevision: preview.planRevision, versionId: result.currentVersionId })
    setPreview(null)
    await refreshAfterSave(result.currentVersionId === preview.baseVersionId ? '公众号封面已更新' : '图片已应用并保存为文章新版本')
  }
  const handleAppliedResult = (action: 'preview' | 'undo') => void run(action === 'preview' ? '核对配图版本' : '撤销应用', async () => {
    if (!applied) return
    // 其他入口也能更新稿件和方案，动作执行前再读一次，不能只依赖页面快照。
    const sequence = loadSequence.current
    const [latest, latestPlans] = await Promise.all([window.moliu.articles.getSummary(articleId), api().plans(articleId)])
    if (sequence !== loadSequence.current) return
    if (!currentVisualApplication(applied, articleId, latest, latestPlans.find(item => item.id === applied.planId))) {
      setLastApplied(null)
      await onApplied()
      await reload(applied.planId)
      setNotice('正文或配图方案已变化，请重新预览后再操作。')
      return
    }
    if (action === 'preview') { onPreviewApplied?.(applied.versionId); return }
    await api().undo({ planId: applied.planId, expectedVersionId: applied.versionId })
    setLastApplied(null)
    await refreshAfterSave('已撤销本次配图，文章保留历史版本')
  }, false)
  const selectedImageModel = imageModels.find(m => encodeModelTarget(m.provider.id, m.model.modelId) === imageTarget)?.model
  return <section className="visual-studio-workflow page-workspace" data-stage={stage} aria-label="分步配图">
    <div className="studio-config-column">
    <nav className="studio-stages workflow-rail" aria-label="配图流程步骤">
      {([['plan', '内容方案', '方案'], ['style', '风格与提示词', '风格'], ['images', '生成与选图', '生图'], ['apply', '应用文章', '应用']] as const).map(([id, title, shortTitle], index) => (
        <button
          key={id}
          type="button"
          className="studio-stage"
          aria-label={`${index + 1} ${title}`}
          disabled={(id === 'images' || id === 'apply') && !plan}
          aria-current={stage === id ? 'step' : undefined}
          onClick={() => setStage(id)}
        >
          <span className="studio-stage-number">{index + 1}.</span><span>{shortTitle}</span>
        </button>
      ))}
    </nav>
    {stage === 'plan' && (
    <section className="studio-plan-settings" aria-labelledby="studio-plan-settings-title">
    <h3 id="studio-plan-settings-title" className="workspace-panel-title">内容方案设置</h3>
    <fieldset disabled={Boolean(busy)} className="studio-controls studio-content-controls">
      <div className="field"><span className="field-label">搜索并选择文章</span><ArticlePicker value={articleId} onChange={id => void (async () => { if (await canDiscard()) onArticleChange(id) })()} /></div>
      <label className="field"><span>方案模型</span><Select ariaLabel="配图方案模型" value={textTarget} onChange={setTextTarget} options={textModels.map(m => ({ value: encodeModelTarget(m.provider.id,m.model.modelId), label: m.model.displayName, hint: m.provider.displayName }))} /></label>
      <label className="field"><span>生图模型</span><Select ariaLabel="配图生图模型" value={imageTarget} onChange={setImageTarget} emptyText="还没有可用的生图模型：到「模型配置」把供应商的模型类型设为「生图」并启用后，模型会出现在这里" options={imageModels.map(m => ({ value: encodeModelTarget(m.provider.id,m.model.modelId), label: m.model.displayName, hint: m.provider.displayName }))} /></label>
      <div className="field"><span className="field-label">正文图数量</span><Select ariaLabel="正文图数量" value={count} onChange={setCount} options={[{value:'auto',label:'AI 推荐'},...[0,1,2,3,4,5,6,7,8].map(n => ({value:String(n),label:`${n} 张`}))]} /></div>
      <div className="field"><span className="field-label">配图密度</span><Segmented<'minimal'|'standard'|'rich'> ariaLabel="配图密度" value={density} onChange={value => setDensity(value)} options={[{value:'minimal',label:'精简'},{value:'standard',label:'标准'},{value:'rich',label:'丰富'}]} /></div>
      <label className="studio-checkbox"><input type="checkbox" checked={cover} onChange={e => setCover(e.target.checked)} />公众号封面</label>
      <label className="studio-checkbox"><input type="checkbox" checked={header} onChange={e => setHeader(e.target.checked)} />正文顶部图</label>
      <button type="button" className="button ghost compact studio-recommend" onClick={() => { setCount('auto'); setDensity('standard'); setCover(true); setHeader(true); setNotice('已应用推荐设置，请确认文章与方案模型后生成方案') }}>使用推荐设置</button>
      <button className="button primary" aria-describedby={blockedPlan ? 'studio-plan-blocked' : undefined} disabled={!article || !textTarget} onClick={() => void run('规划内容', async () => { if (!(await canDiscard())) return; const next = await api().plan({ ...target(textTarget), articleId, count: count === 'auto' ? 'auto' : Number(count), density, cover, header, maxInline: 8 }); await reload(next.id);setNotice('方案已生成。先确认使用哪些图片，再继续配置风格。')
        requestAnimationFrame(() => {
          const result = document.querySelector<HTMLElement>('#studio-plan-preview-title')
          result?.scrollIntoView({block:'start'})
          result?.focus({preventScroll:true})
        }) })}>{busy === '规划内容' ? '正在生成方案…' : 'AI 生成配图方案'}</button>
      {blockedPlan && <p className="micro-copy studio-field-hint" id="studio-plan-blocked">{blockedPlan}</p>}
    </fieldset>
    </section>
    )}
    </div>
    <div className="studio-flow-content workflow-content">
    {stage !== 'plan' && <header className="studio-workflow-header">
      <h2 className="workspace-panel-title">{stage === 'style' ? '风格与提示词' : stage === 'images' ? '生成与选图' : '应用到正文'}</h2>
      {stage === 'style' && <button className="button secondary compact" disabled={Boolean(busy)} onClick={() => { setStyleEdit(newStyle()); setHistory([]); setStyleDirty(false) }}>创建配图风格</button>}
    </header>}
    {busy && <div role="status" className="studio-actions studio-running"><span>{busy}…</span>{busy.startsWith('添加候选图') ? <button className="button danger compact" onClick={() => { stop.current = true }}>停止添加</button> : <button className="button danger compact" onClick={() => void window.moliu.generation.cancel('visuals')}>停止任务</button>}</div>}
    {dirty&&<div className="studio-actions"><span role="status">{draftStatus}</span><button className="button secondary" disabled={Boolean(busy)} onClick={()=>void run('保存方案',save)}>保存方案修改</button></div>}
    {conflictDraft?.plan&&<details className="studio-draft-conflict"><summary>发现旧版本草稿，查看与当前方案的差异</summary><div className="studio-diff"><pre>当前方案：{JSON.stringify(plan?.pictures.map(p=>({内容:p.subject,提示词:p.prompt})),null,2)}</pre><pre>保留的草稿：{JSON.stringify(conflictDraft.plan.pictures.map(p=>({内容:p.subject,提示词:p.prompt})),null,2)}</pre></div><button className="button secondary" onClick={()=>{if(plan&&conflictDraft.plan){const original=conflictDraft.plan;let nextSlot=plan.nextSlot;change({...plan,style:original.style,pictures:original.pictures.map(p=>{const current=plan.pictures.find(i=>i.id===p.id);return {...p,slot:current?.slot??(p.kind==='cover'?0:nextSlot++),selectedAssetId:current?.selectedAssetId,approvedAssetSignature:current?.approvedAssetSignature}})});setConflictDraft(null)}}}>将草稿内容载入当前方案检查</button></details>}
    {error && <p className="inline-alert" role="alert">{error}{lastRun.current && !busy && <button className="text-button" onClick={() => { const last = lastRun.current; if (last) void run(last.name, last.action) }}>重试「{lastRun.current.name}」</button>}</p>}{notice && <p role="status" className="form-hint">{notice}</p>}
    {plan&&<div className="studio-generation-options studio-image-section">
      <div className="field"><span className="field-label">出图质量</span><Segmented<ImageQuality> ariaLabel="出图质量" value={quality} onChange={value=>setQuality(value)} options={[{value:'low',label:'低',title:'快速样图'},{value:'medium',label:'中',title:'正文配图'},{value:'high',label:'高',title:'封面精修'}]} /></div>
      <div className="field"><span className="field-label">分辨率</span><Segmented<ImageResolution> ariaLabel="生图分辨率" value={resolution} onChange={value=>setResolution(value)} options={['1k','2k','4k'].map(value=>({value: value as ImageResolution,label:value.toUpperCase()}))} /></div>
      <p className="form-hint">单张预计费用：{selectedImageModel?.pricePerImage !== undefined ? `$${selectedImageModel.pricePerImage.toFixed(3)}` : '未知（模型未配置价格）'}；质量与分辨率会影响实际费用。</p>
      <p>本方案已记录图片费用：${assets.reduce((sum,a)=>sum+(a.costUsd??0),0).toFixed(3)}{assets.some(a=>a.costEstimated)?'（含估算）':''}{assets.filter(a=>a.source==='generated'&&a.costUsd===undefined).length?`；${assets.filter(a=>a.source==='generated'&&a.costUsd===undefined).length} 张费用未知`:''}。</p>
    </div>}
    {jobs.length > 0 && <details className="studio-jobs" open>
      <summary aria-live="polite">后台配图任务 · {latestBatchId && '最近一批 '}{visualJobSummary(latestBatch)}</summary>
      {latestBatch.length < jobs.length && <p className="form-hint">本方案累计：{visualJobSummary(jobs)}</p>}
      <div className="studio-job-list">
        {[...jobs].reverse().map(job => <div className="studio-job" key={job.id}>
          <span>{plan?.pictures.find(p => p.id === job.pictureId)?.subject ?? '已移除图片项'}
            {job.candidateIndex && (job.input.count ?? 1) > 1 ? `（候选 ${job.candidateIndex}/${job.input.count}）` : ''} · {jobStatus[job.status]}
            {job.error && <small>{job.error}</small>}
          </span>
          <div className="studio-actions">{jobActions(job).map(action =>
            <button className="button ghost compact" key={action} disabled={Boolean(busy)} onClick={() => void run('更新任务', () => controlJob(job, action))}>{actionLabel[action]}</button>
          )}</div>
        </div>)}
      </div>
    </details>}
    {stage === 'plan' && <section className="studio-plan-preview" aria-labelledby="studio-plan-preview-title">
      <header><h3 id="studio-plan-preview-title" tabIndex={-1} className="workspace-panel-title">配图方案预览</h3>{plan && <small>建议 {plan.pictures.length} 张 · 已勾选 {includedCount} 张</small>}</header>
      <p>{plan ? plan.reasoning || '在下方检查每个图位的内容和理由。' : article ? '生成后会列出推荐图位、配图理由和插入位置。' : '选好文章后，在左侧生成配图方案。'}</p>
      {plan && <button className="button secondary" disabled={unavailable} onClick={() => setStage('style')}>下一步：风格与提示词</button>}
    </section>}
    <div className="studio-plan-workspace">

    <section className="studio-plan-outline" aria-labelledby="studio-plan-outline-title">
      <header className="studio-outline-header"><h3 id="studio-plan-outline-title" className="workspace-panel-title">文章结构</h3><button className="button secondary compact" disabled={Boolean(busy)} onClick={() => { setStyleEdit(newStyle()); setHistory([]); setStyleDirty(false) }}>创建配图风格</button></header>
      {blocks.length > 0 ? (
        <ol style={{ paddingInlineStart: `calc(${String(blocks.length).length}ch + 1.5em)` }}>
          {blocks.map(block => <li key={block.start}>{block.text}</li>)}
        </ol>
      ) : <p className="micro-copy">选择有正文的文章后查看段落。</p>}
    </section>
    </div>
    <details ref={styleLibrary} className="studio-style-library studio-style-section"><summary>配图风格库（{styles.filter(s => !s.archived).length} 个可用风格）</summary><div className="studio-style-grid">{styles.map(style => <article key={style.id} className="studio-style-card">{style.references[0] && <img src={style.references[0].url} alt={`${style.name}参考图`} />}<strong>{style.name} · V{style.version}{style.archived ? ' · 已归档' : ''}</strong><p>{style.description}</p><div className="studio-actions"><button className="button ghost compact" disabled={Boolean(busy)} onClick={() => { setStyleEdit({ id: style.id, expectedVersionId: style.versionId, name: style.name, description: style.description, colors: style.colors, medium: style.medium, composition: style.composition, avoid: style.avoid, references: style.references, extra: style.extra ?? [] }); setStyleDirty(false); setHistory([]) }}>编辑</button><button className="button ghost compact" disabled={Boolean(busy)} onClick={() => void run('归档风格', async () => { await api().archiveStyle(style.id,!style.archived); setStyles(await api().styles()) })}>{style.archived ? '恢复' : '归档'}</button></div></article>)}</div>{!styles.length && <p className="form-hint">还没有风格，创建后可在所有文章的配图方案中复用。</p>}</details>
    {article?.accountId && <label className="field studio-style-section"><span>当前公众号的默认配图风格</span><Select ariaLabel="当前公众号的默认配图风格" disabled={Boolean(busy)} value={defaultId} onChange={value => void run('绑定风格', async () => { await api().bindStyle(article.accountId!,value || null); setDefaultId(value); setNotice('默认风格已更新，下次创建配图方案时生效') })} options={[{value:'',label:'不设置默认'},...styles.filter(s => !s.archived || s.id === defaultId).map(s => ({value:s.id,label:`${s.name}${s.archived ? '（已归档）' : ''}`}))]} /></label>}
    {plans.length > 0 && <label className="field"><span>配图方案</span><Select ariaLabel="配图方案" disabled={Boolean(busy)} value={plan?.id ?? ''} onChange={id => void run('切换方案', async () => { if (await canDiscard()) await reload(id) })} options={plans.map(p => ({value:p.id,label:`${p.title} · ${new Date(p.createdAt).toLocaleString()} · ${p.pictures.length} 张`}))} /></label>}
    {stage === 'style' && !plan && <p className="studio-empty">还没有正文配图方案。可以在这里管理风格，或先<button type="button" className="text-button" onClick={() => setStage('plan')}>返回方案</button>选择文章。</p>}
    {plan && <>
      {article && article.rawMarkdown !== plan.sourceMarkdown && article.currentVersionId !== plan.articleVersionId && !applied && <p className="inline-alert">当前正文与方案来源不同。生成新提示词和图片请回到第 1 步重新规划；已有正文图可在应用预览中逐张确认位置。</p>}

      {stage === 'style' && <div className="studio-actions"><button className="button secondary" disabled={unavailable} onClick={() => setStage('images')}>下一步：生成与选图</button></div>}
      {stage === 'images' && <div className="studio-action-band">
        <span><strong>已采用 {adoptedCount} / {includedCount}</strong><small>{!imageTarget ? '未选择生图模型，可先导入候选。' : !includedCount ? '先到第 1 步勾选要用的图位。' : !readyCount ? '可导入候选，或先到第 2 步准备生图提示词。' : `有 ${readyCount} 个图位的提示词已就绪。`}</small></span>
        <div className="studio-actions">
          <button className="button primary studio-image-section" disabled={unavailable || !imageTarget || !readyCount} onClick={() => void run('批量生成', () => generateCandidates())}>生成剩余图片／更新旧图</button>
          <button className="button secondary" disabled={unavailable || !article || plan.articleId !== articleId} onClick={openApply}>预览并应用文章</button>
        </div>
      </div>}
      {stage === 'apply' && <div className="studio-action-band">
        <span><strong>{applied ? '配图已保存' : '应用前检查'}</strong><small>{applied ? '可以继续查看新版本的手机排版。' : `已采用 ${adoptedCount} / ${includedCount} 个图位。先预览插图位置与封面。`}</small></span>
        <div className="studio-actions"><button className="button secondary" disabled={unavailable} onClick={() => setStage('images')}>返回选图</button><button className="button secondary" disabled={unavailable || !article || plan.articleId !== articleId} onClick={openApply}>预览并应用文章</button></div>
      </div>}
      {stage === 'apply' && applied && onPreviewApplied && <button className="button primary" disabled={unavailable} onClick={() => handleAppliedResult('preview')}>预览已应用的图文</button>}
      <fieldset disabled={Boolean(busy)} className="studio-controls studio-style-controls">
        <label className="field studio-style-section"><span>提示词模型</span><Select ariaLabel="配图提示词模型" value={promptTarget} onChange={setPromptTarget} options={textModels.map(({provider,model})=>({value:encodeModelTarget(provider.id,model.modelId),label:model.displayName,hint:provider.displayName}))} /></label>
        <label className="field"><span>本篇配图风格{plan.style ? ` · V${plan.style.version}` : ''}</span><Select ariaLabel="本篇配图风格" value={plan.style?.id ?? ''} onChange={value => change({ ...plan, style: styles.find(s => s.id === value) })} options={[{value:'',label:'简洁通用风格'},...styles.filter(s => !s.archived || s.id === plan.style?.id).map(s => ({value:s.id,label:s.name}))]} /></label>
        {plan.style && styles.some(s => s.id === plan.style!.id && s.versionId !== plan.style!.versionId) && <button className="button ghost" onClick={() => change({ ...plan, style: styles.find(s => s.id === plan.style!.id) })}>使用此风格的最新版本</button>}
        <div className="field"><span className="field-label">参考方式</span><Segmented<'image'|'text'> ariaLabel="参考方式" value={referenceMode} onChange={value => setReferenceMode(value)} options={[{value:'image',label:'图片参考'},{value:'text',label:'仅文字'}]} /></div>
        <label className="studio-translate-toggle"><input type="checkbox" checked={translateToEnglish} onChange={(event) => { setTranslateToEnglish(event.target.checked); localStorage.setItem('moliu:studio-translate-en', event.target.checked ? '1' : '0') }} />最终提示词翻译为英文</label>
        <label className="studio-translate-toggle" title="打开后进入工作台时自动清理超过 30 天未被选用且未被文章引用的候选图">
          <input type="checkbox" checked={autoPrune} onChange={(event) => { setAutoPrune(event.target.checked); localStorage.setItem('moliu:studio-auto-prune', event.target.checked ? '1' : '0') }} />自动清理 30 天前未选用候选
        </label>

        <button className="button secondary" disabled={dirty || !promptTarget} onClick={() => void run('生成提示词', async () => { const next = await api().prompts({ ...target(promptTarget), planId: plan.id, expectedRevision: plan.revision, translateToEnglish }); setPlan(next); setNotice(`提示词已更新${translateToEnglish ? '（英文）' : ''}。请核对后再去生成图片。`) })}>生成／更新提示词</button>
        <button className="button ghost" disabled={dirty || !promptTarget || !plan.pictures.some(p => p.prompt.trim())} title="用提示词模型回看每张图与挂载位置的匹配度，只给结论不自动重生成" onClick={() => void run('匹配度回看', async () => { const next = await api().review({ ...target(promptTarget), planId: plan.id, expectedRevision: plan.revision }); setPlan(next); const bad = next.pictures.filter(p => p.review && p.review.verdict !== 'match').length; setNotice(bad ? `回看完成：${bad} 张图匹配度存疑，见各图标注` : '回看完成：所有配图与位置匹配') })}>匹配度回看</button>
        <button className="button ghost" disabled={plan.pictures.length >= 12} onClick={() => { const slot = Math.max(plan.nextSlot,...plan.pictures.map(p => p.slot + 1),...assets.map(a => a.slot + 1)); change({ ...plan, pictures: [...plan.pictures, { id: crypto.randomUUID(), kind: 'inline', slot, subject: '新增配图', purpose: '', ratio: '16:9', alt: '', caption: '', priority: 'optional', anchor: { block: '', occurrence: 0, placement: 'top' }, prompt: '', promptLocked: false }] }) }}>新增正文图</button>
      </fieldset>
      {plan.promptsStale && <p className="form-hint">内容或风格调整后，请更新提示词再生成图片。</p>}
      {plan.pictures.map((picture,index) => {
        const candidates = assets.filter(a => a.slot === picture.slot && a.kind === (picture.kind === 'header' ? 'inline' : picture.kind))
        return <article className="studio-picture" data-included={pictureIncluded(picture)} key={picture.id}>
          <div className="studio-step-title"><strong>{index+1}. {label[picture.kind]} · {picture.subject}</strong><label className="studio-checkbox"><input type="checkbox" checked={pictureIncluded(picture)} disabled={Boolean(busy)} onChange={e => editPicture(picture.id,{ included:e.target.checked })} />使用这张图</label>{stage === 'images' && <small className={picture.selectedAssetId && pictureIncluded(picture) ? 'studio-slot-state is-adopted' : 'studio-slot-state'}>{!pictureIncluded(picture) ? '已排除' : picture.selectedAssetId ? '已采用' : candidates.length ? `${candidates.length} 张待选` : '暂无候选'}</small>}{picture.review && <span className={`badge ${picture.review.verdict === 'match' ? 'success' : picture.review.verdict === 'weak' ? 'warning' : 'danger'}`} title={picture.review.reason}>{picture.review.verdict === 'match' ? '匹配' : picture.review.verdict === 'weak' ? '弱相关' : '不匹配'}</span>}<div className="studio-actions"><button disabled={Boolean(busy) || index === 0} className="button ghost compact" onClick={() => { const next = [...plan.pictures]; [next[index-1],next[index]] = [next[index],next[index-1]]; change({ ...plan,pictures:next }) }}>上移</button><button disabled={Boolean(busy)} className="button ghost compact" onClick={() => change({ ...plan,pictures:plan.pictures.filter(p => p.id !== picture.id) })}>移除图片项</button></div></div>
          {stage === 'images' && <details className="studio-image-prompt"><summary>查看配图理由和生图提示词</summary><p>{picture.purpose || '未填写配图理由'}</p><p>{picture.prompt || '尚未生成提示词'}</p></details>}
          <fieldset disabled={Boolean(busy)} className="studio-picture-fields">
            <label className="field" data-field="brief"><span>画面内容</span><textarea value={picture.subject} onChange={e => editPicture(picture.id,{ subject:e.target.value })} /></label>
            <label className="field" data-field="brief"><span>配图理由</span><textarea value={picture.purpose} onChange={e => editPicture(picture.id,{ purpose:e.target.value })} /></label>
            <label className="field" data-field="brief"><span>比例</span><Select ariaLabel="比例" value={picture.ratio} onChange={value => editPicture(picture.id,{ ratio:value })} options={['21:9','16:9','4:3','3:4','1:1'].map(value => ({value,label:value}))} /></label>
            <label className="field" data-field="style"><span>单张风格</span><Select ariaLabel="单张风格" value={picture.style?.id ?? ''} onChange={value => editPicture(picture.id,{ style: styles.find(s => s.id === value) })} options={[{value:'',label:'沿用本篇风格'},...styles.filter(s => !s.archived || s.id === picture.style?.id).map(s => ({value:s.id,label:s.name}))]} />{picture.style && <small>本图使用独立风格，可能与整篇不同</small>}</label>
            {picture.kind === 'inline' && <label className="field studio-wide" data-field="brief"><span>插入位置（当前文章）</span><Select ariaLabel="插入位置" value={JSON.stringify(picture.anchor)} onChange={value => editPicture(picture.id,{ anchor:JSON.parse(value) })} options={positionOptions(picture)} /></label>}
            <label className="field" data-field="brief"><span>替代文本</span><input value={picture.alt} onChange={e => editPicture(picture.id,{ alt:e.target.value })} /></label>
            <label className="field" data-field="brief"><span>图注（留空则隐藏）</span><input value={picture.caption} onChange={e => editPicture(picture.id,{ caption:e.target.value })} /></label>
            <label data-field="brief"><input type="checkbox" checked={picture.priority === 'required'} onChange={e => editPicture(picture.id,{ priority:e.target.checked ? 'required' : 'optional' })} />应用前必须选图</label>
            <label data-field="prompt"><input type="checkbox" checked={picture.promptLocked} disabled={!picture.prompt.trim() && !picture.promptLocked} onChange={e => editPicture(picture.id,{ promptLocked:e.target.checked })} />锁定本图提示词{picture.promptLocked && picture.promptStale && <small> · 风格或内容已变化，请解锁或手动改写</small>}</label>
            <label className="field studio-wide" data-field="prompt"><span>生图提示词</span><textarea rows={4} value={picture.prompt} onChange={e => editPicture(picture.id,{ prompt:e.target.value, ...(e.target.value.trim() ? {} : { promptLocked:false }) })} /></label>
          </fieldset>
          <div className="studio-actions studio-image-actions"><button className="button secondary" disabled={unavailable || !pictureIncluded(picture) || (picture.promptStale ?? plan.promptsStale) || !picture.prompt.trim() || !imageTarget || Boolean(pendingPictureJob(jobs, picture.id))} onClick={() => void run('生成样图',() => generateCandidates(picture))}>{candidates.length ? '重新生成候选图' : '生成本图／样图'}</button><label className="studio-candidate-count">候选<select aria-label="候选张数" disabled={Boolean(busy)} value={candidateCount(picture)} onChange={e => {
            const next = Number(e.target.value)
            setCandidateCounts(current => ({ ...current, [picture.id]: next }))
          }}>{[1,2,3,4].map(n => <option key={n} value={n}>{n} 张</option>)}</select></label><button type="button" className="button ghost" disabled={unavailable || !pictureIncluded(picture)} onClick={() => document.getElementById(`studio-file-${picture.id}`)?.click()}>导入本地候选图</button><input id={`studio-file-${picture.id}`} disabled={unavailable} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { const file = e.target.files?.[0]; e.target.value=''; if(file) void run('导入候选图',async () => { await window.moliu.visuals.importImageData({ packId:plan.id,kind:picture.kind==='header'?'inline':picture.kind,slot:picture.slot,prompt:picture.prompt,fileName:file.name,data:await file.arrayBuffer() }); await refreshProgress(plan.id) }) }} />
          <button className="button ghost compact" disabled={unavailable || !pictureIncluded(picture)} onClick={() => void run('打开独立生图库',async () => {
            const items = (await api().listIndependent()).filter(item => item.status === 'completed' && item.image)
            setLocalPicker({picture,items})
          })}>从独立生图库添加候选</button></div>
          <div className="studio-candidates">{candidates.map(asset => <figure className={picture.selectedAssetId === asset.id && pictureIncluded(picture) ? 'studio-candidate-adopted' : undefined} key={asset.id}><img src={asset.url} alt={picture.alt || picture.subject} /><figcaption><small>{assetStates.find(s=>s.assetId===asset.id)?.status==='outdated'?'基于旧内容／旧风格，需要更新':assetStates.find(s=>s.assetId===asset.id)?.status==='current'?'符合当前方案':'导入或历史图片，请核对效果'}</small><button className="button secondary compact" disabled={unavailable || picture.selectedAssetId===asset.id&&(assetStates.find(s=>s.assetId===asset.id)?.status==='current'||picture.approvedAssetSignature===pictureSignature(plan,picture))} onClick={() => void run('采用图片',async () => { const state=assetStates.find(s=>s.assetId===asset.id)?.status;const outdated=state==='outdated'||state==='unverified'&&asset.source==='generated';if(outdated&&!(await confirm({title:'沿用旧内容或旧风格的图片？',message:'这张图的生成参数与当前方案不同。确认后会沿用此图；也可以重新生成。',confirmLabel:'确认沿用'})))return;setPlan(await api().select({planId:plan.id,pictureId:picture.id,assetId:asset.id,expectedRevision:plan.revision,allowOutdated:outdated})) })}>{picture.selectedAssetId===asset.id ? assetStates.find(s=>s.assetId===asset.id)?.status==='outdated'&&picture.approvedAssetSignature!==pictureSignature(plan,picture)?'确认沿用旧图':'已采用' : '采用此图'}</button><button className="button ghost compact" disabled={Boolean(busy)} onClick={() => void run('创建风格',async () => { const ref = await api().referenceFromAsset(asset.id); setStyleEdit({...newStyle(),name:'新配图风格',references:[ref]});setStyleDirty(true) })}>存为风格</button></figcaption></figure>)}</div>
        </article>
      })}
      {/* 批量按钮在未选生图模型时会被禁用：就近解释原因，并给一键回第 1 步的路径 */}
      {!imageTarget && <p className="inline-alert studio-image-section" role="status">还没有选择生图模型，无法批量生成。<button className="text-button" onClick={() => setStage('plan')}>回到第 1 步选择</button></p>}
      {stage === 'apply' && applied && <div className="studio-actions"><button className="button ghost" disabled={unavailable} onClick={() => handleAppliedResult('undo')}>撤销本次应用</button></div>}
    </>}

    </div>
    {styleEdit && <ModalBase open titleId="visual-style-editor" className="studio-dialog" scrollBody onClose={() => { if(!busy) void closeStyle() }}><header><h2 id="visual-style-editor">{styleEdit.id ? '编辑配图风格' : '创建配图风格'}</h2><button className="icon-button" aria-label="关闭" disabled={Boolean(busy)} onClick={() => void closeStyle()}><X size={20} /></button></header><fieldset disabled={Boolean(busy)}>
      <div className="studio-style-fields">
        {([['name','风格名称','例如：极简科技扁平插画'],['medium','表现方式／材质','例如：矢量线条、细腻纸张肌理'],['colors','色彩','例如：墨蓝主色配合雾灰留白'],['composition','构图规则','例如：居中主体，四周留出呼吸感']] as const).map(([key,title,placeholder]) => <label className="field" key={key}><span>{title}</span><textarea rows={2} placeholder={placeholder} value={styleEdit[key]} onChange={e => updateStyle({[key]:e.target.value})} /></label>)}
        <label className="field studio-span-2"><span>风格描述</span><textarea rows={3} placeholder="补充整体氛围、光影与视觉基调…" value={styleEdit.description} onChange={e => updateStyle({description:e.target.value})} /></label>
        <label className="field studio-span-2"><span>避免内容</span><textarea rows={2} value={styleEdit.avoid} onChange={e => updateStyle({avoid:e.target.value})} /></label>
      </div>
      <div className="studio-extra-fields">
        <span className="studio-extra-title">自定义字段<span>（会按顺序并入风格描述）</span></span>
        {(styleEdit.extra ?? []).map((field, index) => <div className="studio-extra-field" key={field.id}>
          <input aria-label={`自定义字段 ${index + 1} 名称`} placeholder="字段名（如：质感）" autoComplete="off" value={field.name} maxLength={30} onChange={e => updateStyle({ extra: (styleEdit.extra ?? []).map(f => f.id === field.id ? { ...f, name: e.target.value } : f) })} />
          <textarea aria-label={`自定义字段 ${index + 1} 内容`} placeholder="字段内容" rows={2} value={field.value} maxLength={500} onChange={e => updateStyle({ extra: (styleEdit.extra ?? []).map(f => f.id === field.id ? { ...f, value: e.target.value } : f) })} />
          <button className="icon-button danger" aria-label={`删除自定义字段 ${index + 1}`} disabled={Boolean(busy)} onClick={() => updateStyle({ extra: (styleEdit.extra ?? []).filter(f => f.id !== field.id) })}><X size={16} /></button>
        </div>)}
        <button className="button ghost compact" disabled={Boolean(busy) || (styleEdit.extra?.length ?? 0) >= 10} onClick={() => updateStyle({ extra: [...(styleEdit.extra ?? []), { id: crypto.randomUUID(), name: '', value: '' }] })}><Plus size={16} />添加字段</button>
      </div>
      <div className="studio-reference-input"><label htmlFor="studio-reference-file">主参考图（PNG／JPG／WebP，10MB 以内）</label><div className="studio-reference-controls"><input id="studio-reference-file" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => {const file=e.target.files?.[0];if(file) void run('保存参考图',async()=>{updateStyle({references:[await api().importReference(await file.arrayBuffer())]})})}} />
      <button className="button secondary" disabled={!imageTarget || !styleEdit.name.trim()} onClick={() => void run('生成风格样图',async()=>{const ref=await api().sampleStyle({...target(imageTarget),style:styleEdit});updateStyle({references:[ref]})})}>按描述生成风格样图</button></div></div>
      {styleEdit.references[0] && <><img className="studio-reference" src={styleEdit.references[0].url} alt="风格参考图" /><div className="studio-actions"><button className="button ghost" disabled={!textTarget} onClick={() => void run('分析参考图',async()=>{updateStyle({description:await api().analyzeReference({...target(textTarget),referenceId:styleEdit.references[0].id})})})}>AI 提取风格描述</button><button className="button ghost" onClick={()=>updateStyle({references:[]})}>移除参考图</button></div></>}
<div className="studio-sample-options"><small>按描述生成会产生一次生图费用。</small><details><summary>风格样图记录与恢复</summary>{samples.slice(0,10).map(task=><div className="studio-sample-record" key={task.id}><p>{task.style.name} · {{running:'生成中',completed:'已完成',unknown:'结果待核对',failed:'失败'}[task.status]}</p>{task.reference&&<><img className="studio-reference" src={task.reference.url} alt={task.style.name}/><button className="button ghost" onClick={()=>updateStyle({name:task.style.name,description:task.style.description,medium:task.style.medium,colors:task.style.colors,composition:task.style.composition,avoid:task.style.avoid,references:[task.reference!],extra:task.style.extra ?? []})}>载入这张样图及风格参数</button></>}{task.error&&<p className="form-hint">{task.error}</p>}</div>)}<button className="button secondary" onClick={()=>void run('续查样图',async()=>{await api().recheckSamples();setSamples(await api().samples())})}>续查已提交样图（不重新生图）</button></details></div>
      {styleEdit.id && <button className="button ghost" onClick={()=>void run('读取历史',async()=>setHistory(await api().styleHistory(styleEdit.id!)))}>查看历史版本</button>}
      {history.map(s=><div key={s.versionId}>V{s.version} · {s.name}<button className="button ghost compact" onClick={()=>updateStyle({name:s.name,description:s.description,medium:s.medium,colors:s.colors,composition:s.composition,avoid:s.avoid,references:s.references,extra:s.extra ?? []})}>载入参数</button></div>)}
    </fieldset>{error && <p role="alert" className="inline-alert">{error}</p>}<footer className="studio-actions"><button className="button secondary" disabled={Boolean(busy)} onClick={()=>void closeStyle()}>取消</button><button className="button primary" disabled={Boolean(busy)||!styleEdit.name.trim()} onClick={()=>void run('保存风格',async()=>{await api().saveStyle(styleEdit);setStyles(await api().styles());setStyleEdit(null);setStyleDirty(false);setNotice('风格已保存，可在方案中选择')})}>保存风格版本</button>{busy && <button className="button danger" onClick={() => void window.moliu.generation.cancel('visuals')}>停止任务</button>}</footer></ModalBase>}
    {localPicker && <ModalBase open titleId="visual-independent-picker" className="studio-dialog" scrollBody onClose={()=>{if(!busy)setLocalPicker(null)}}>
      <header><h2 id="visual-independent-picker">为{localPicker.picture.subject}选择本地图</h2><button className="icon-button" aria-label="关闭" disabled={Boolean(busy)} onClick={() => setLocalPicker(null)}><X size={20}/></button></header>
      <p className="form-hint">选择后只添加为候选图，不会扣费、改动正文或自动采用。</p>
      {error && <p className="inline-alert" role="alert">{error}</p>}
      {!localPicker.items.length ? <p>独立生图库目前还没有已完成的图片。</p> :
        <div className="studio-candidates">{localPicker.items.map(item => <figure key={item.id}>
          <img src={item.image?.url} alt={item.input.prompt.slice(0,80)} loading="lazy"/>
          <figcaption><small>{item.input.prompt.slice(0,80)}</small><button className="button secondary compact" disabled={unavailable} onClick={() => void run('添加图片候选', async () => {
            if (!plan) return
            await api().reuseIndependent({id:item.id,articleId:plan.articleId,planId:plan.id,pictureId:localPicker.picture.id,expectedRevision:plan.revision})
            await refreshProgress(plan.id)
            setLocalPicker(null)
            setNotice('已加入本图候选，请检查效果后采用')
          })}>添加为候选</button></figcaption>
        </figure>)}</div>}
    </ModalBase>}
    {preview && <ModalBase open titleId="visual-application-preview" className="studio-dialog studio-apply-dialog" scrollBody onClose={()=>{if(!busy)setPreview(null)}}><header><h2 id="visual-application-preview">配图应用预览</h2><button className="icon-button" aria-label="关闭" disabled={Boolean(busy)} onClick={()=>setPreview(null)}><X size={20} /></button></header><p>插入 {preview.inserted} 张正文图片{preview.coverAssetId ? '，并设置公众号封面' : ''}。{preview.hasChanges ? '确认后保存配图改动。' : '与当前已保存内容无差异，不会生成新版本。'}</p>{preview.conflicts.filter(c=>!preview.suggestions?.some(s=>{const picture=plan?.pictures.find(p=>p.id===s.pictureId);return picture && c===`「${picture.subject}」的位置需要重新确认`})).map(c=><p className="inline-alert" key={c}>{c}</p>)}<div className="studio-anchor-suggestions">{preview.suggestions?.map((suggestion,i)=><div className="studio-anchor-suggestion" key={i}><strong className="studio-anchor-warning" title={`原位置：${suggestion.previousBlock}`}>⚠ 「{plan?.pictures.find(p=>p.id===suggestion.pictureId)?.subject ?? suggestion.previousBlock.slice(0,80)}」的位置需要重新确认</strong><p>建议位置：{suggestion.anchor.block.slice(0,180)}（文本相似度 {Math.round(suggestion.score*100)}%）</p><button className="button secondary" disabled={Boolean(busy)} onClick={()=>void run('确认插图位置',async()=>{const saved=await api().savePlan({...plan!,pictures:plan!.pictures.map(p=>p.id===suggestion.pictureId?{...p,anchor:suggestion.anchor}:p)});setPlan(saved);await previewPlan(saved)})}>确认此位置并重新预览</button></div>)}</div>{preview.coverAssetId && <figure className="studio-preview-cover">{assets.find(item => item.id === preview.coverAssetId) && <img src={assets.find(item => item.id === preview.coverAssetId)?.url} alt="已选的公众号封面" />}<figcaption>公众号封面（不会插入正文）</figcaption></figure>}<div className="studio-article-preview-wrap"><article className="layout-html studio-article-preview" dangerouslySetInnerHTML={{__html:sanitizeHtml(preview.html)}} /></div>{error&&<p role="alert" className="inline-alert">{error}</p>}<footer className="studio-actions"><button className="button primary" disabled={Boolean(busy)||!preview.hasChanges||preview.conflicts.length>0} onClick={()=>void run('应用配图',applyPreview,false)}><Check size={16} />确认应用并保存版本</button><button className="button secondary" disabled={Boolean(busy)} onClick={()=>setPreview(null)}>返回调整</button></footer></ModalBase>}
    {ConfirmPortal}
  </section>
}
