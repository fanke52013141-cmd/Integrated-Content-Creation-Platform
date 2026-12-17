import { useEffect, useRef, useState } from 'react'
import { CircleAlert, Download, ImagePlus, Images, LoaderCircle, Plus, Settings2 } from 'lucide-react'
import type { ProviderSummary } from '../../../shared/contracts'
import type { IndependentImageInput, IndependentImageJob, VisualStyle } from '../../../shared/visual-studio'
import { styleDescription } from '../../../shared/visual-studio'
import { ArticlePicker } from './ArticlePicker'
import { ModalBase } from './ModalBase'
import { Select } from './Select'
import { useConfirm } from './useConfirm'
import { errorMessage } from '../lib'
import { availableImageModels, DEFAULT_IMAGE_MODEL_KEY, decodeModelTarget, encodeModelTarget, useModelTarget } from '../lib/models'
import './independent-visual.css'

const ratios = ['16:9','1:1','3:4','4:3','21:9'] as const
const statusLabel = { running: '生成中', completed: '已完成', unknown: '待核对', failed: '未成功' }

export function IndependentVisualPanel({active, providers, onConfigure, onManageStyles, onOpenArticle}: {
  active: boolean; providers: ProviderSummary[]; onConfigure(): void; onManageStyles(): void; onOpenArticle(id: string, kind: 'cover' | 'inline'): void
}): React.JSX.Element {
  const studio = window.moliu.visuals.studio
  const models = availableImageModels(providers)
  const [model, setModel] = useModelTarget(models, 'moliu:independent-image-model', undefined, [DEFAULT_IMAGE_MODEL_KEY])
  const [styles, setStyles] = useState<VisualStyle[]>([])
  const [jobs, setJobs] = useState<IndependentImageJob[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [pendingPreview, setPendingPreview] = useState<IndependentImageJob>()
  const [missingImageId, setMissingImageId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [styleVersionId, setStyleVersionId] = useState('')
  const [ratio, setRatio] = useState<IndependentImageInput['ratio']>('16:9')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reuseJob, setReuseJob] = useState<IndependentImageJob>()
  const [articleId, setArticleId] = useState('')
  const [kind, setKind] = useState<'inline' | 'cover'>('inline')
  const [lastReuse, setLastReuse] = useState<{id: string; kind: 'inline' | 'cover'}>()
  const resultHeading = useRef<HTMLHeadingElement>(null)
  const acting = useRef(false)
  const confirming = useRef(false)
  const {confirm, ConfirmPortal} = useConfirm()
  const selected = selectedId
    ? jobs.find(job => job.id === selectedId) ?? (pendingPreview?.id === selectedId ? pendingPreview : undefined)
    : jobs[0]
  const style = styles.find(item => item.versionId === styleVersionId)
  const imageModel = models.find(({provider,model: row}) => encodeModelTarget(provider.id,row.modelId) === model)
  const pendingJob = Boolean(pendingPreview || jobs.some(job => job.status === 'running'))
  const matchingUnknown = jobs.find(({status,input}) => status === 'unknown' && imageModel &&
    input.providerId === imageModel.provider.id && input.model === imageModel.model.modelId &&
    input.prompt === prompt.trim() && input.ratio === ratio && input.styleVersionId === style?.versionId &&
    (input.quality ?? 'low') === 'low' && (input.resolution ?? '1k') === '1k')
  const blockedReason = !models.length ? '先在模型配置里启用一个生图模型。'
    : pendingJob ? '已有任务在生成，完成后可继续。'
    : matchingUnknown ? '同样设置的请求尚未确认，先核对原任务，避免重复扣费。'
    : !prompt.trim() ? '先填写生图提示词。'
    : !model ? '请选择生图模型。'
    : styleVersionId && !style ? '原模板已更新或归档，请重新选择。' : ''
  const shownImage = selected?.image && missingImageId !== selected.id ? selected.image : undefined

  useEffect(() => {
    if (!active) return
    let alive = true
    const fetchJobs = () => void studio.listIndependent().then(items => { if (alive) setJobs(items) }).catch(reason => { if (alive) setError(errorMessage(reason)) })
    void studio.styles().then(items => { if (alive) setStyles(items.filter(item => !item.archived)) }).catch(reason => { if (alive) setError(errorMessage(reason)) })
    fetchJobs()
    const timer = window.setInterval(fetchJobs, 1600)
    const updateStyles = () => { void studio.styles().then(items => { if (alive) setStyles(items.filter(item => !item.archived)) }).catch(reason => { if (alive) setError(errorMessage(reason)) }) }
    window.addEventListener('focus', updateStyles)
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener('focus', updateStyles) }
  }, [studio, active])

  const run = async (work: () => Promise<void>) => {
    if (acting.current) return
    acting.current = true; setBusy(true); setError(''); setNotice(''); setLastReuse(undefined)
    try { await work() } catch(reason) { setError(errorMessage(reason)) }
    finally { acting.current = false; setBusy(false) }
  }
  const update = (job: IndependentImageJob) => {
    setJobs(items => [job,...items.filter(item => item.id !== job.id)]); setSelectedId(job.id)
    if (job.status === 'completed') setNotice('图片已保存到独立生图库')

  }
  const askOnce = async (options: Parameters<typeof confirm>[0]): Promise<boolean> => {
    if (acting.current || confirming.current) return false
    confirming.current = true
    try { return await confirm(options) }
    finally { confirming.current = false }
  }
  const start = () => void (async () => {
    const decoded = decodeModelTarget(model)
    if (!decoded || !prompt.trim() || matchingUnknown) return
    if (!await askOnce({title:'生成 1 张图片？',message:'这会向生图服务提交一次请求，可能产生费用。图片独立保存，不改任何文章。',confirmLabel:'确认生成'})) return
    await run(async () => {
    const requestId = crypto.randomUUID()
    const input = { requestId, prompt:prompt.trim(), providerId:decoded.providerId, model:decoded.modelId, ratio, styleId:style?.id, styleVersionId:style?.versionId }
    setSelectedId(requestId)
    setPendingPreview({ id:requestId, status:'running', input, style, createdAt:new Date().toISOString() })
    try { update(await studio.startIndependent(input)) }
    catch (reason) { setSelectedId(''); throw reason }
    finally { setPendingPreview(undefined) }
    })
  })()


  return <section aria-label="独立生图工作区">
    {error && <p className="inline-alert" role="alert">{error}</p>}
    {notice && <p className="independent-notice" role="status">{notice}{notice && lastReuse && <button className="text-button" onClick={() => onOpenArticle(lastReuse.id,lastReuse.kind)}>{lastReuse.kind === 'cover' ? '去发布页选封面' : '去编辑器插图'}</button>}</p>}
    <div className="independent-grid">
      <section className="independent-card" aria-labelledby="independent-create">
        <h2 className="workspace-panel-title" id="independent-create">生成设置</h2>
        <p className="independent-intro">只生成图片，不需要选择文章。</p>
        <label className="field"><span>生图提示词</span><textarea maxLength={6000} rows={4} disabled={busy} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="例如：一只戴银色耳机的橘猫在阅读，奶油鹅黄背景，柔和的晨光" /></label>
        <label className="field independent-style"><span>风格模板</span><Select ariaLabel="风格模板" disabled={busy} value={style?.versionId ?? ''} onChange={setStyleVersionId} options={[{value:'',label:'不使用模板'},...styles.map(item => ({value:item.versionId,label:`${item.name} · V${item.version}`}))]} /></label>
        <div className="independent-options">
          <label className="field"><span>生图模型</span><Select ariaLabel="生图模型" disabled={busy || !models.length} value={model} onChange={setModel} options={models.map(({provider,model}) => ({value:encodeModelTarget(provider.id,model.modelId),label:model.displayName,hint:provider.displayName}))} emptyText="尚未启用生图模型" /></label>
          <label className="field"><span>图片比例</span><Select ariaLabel="图片比例" disabled={busy} value={ratio} onChange={value => setRatio(value as IndependentImageInput['ratio'])} options={ratios.map(value => ({value,label:value}))} /></label>
        </div>
        {style && <details className="independent-style-details"><summary>查看模板提示词</summary><p>{styleDescription(style)}</p><small>这里仅使用模板的文字描述，不上传参考图。</small></details>}
        <div className="independent-actions">
          {!models.length ? <button className="button primary compact" onClick={onConfigure}><Settings2 size={15} />配置生图模型</button> : matchingUnknown
            ? <button className="button secondary" disabled={busy} onClick={() => { setSelectedId(matchingUnknown.id); resultHeading.current?.focus(); resultHeading.current?.scrollIntoView({block:'nearest'}) }}><CircleAlert size={15} />核对原任务</button>
            : <button className="button primary" disabled={busy || Boolean(blockedReason)} onClick={start}><ImagePlus size={15} />生成一张图片</button>}
          <button className="button ghost compact" disabled={busy} onClick={onManageStyles}>管理风格模板</button>
        </div>
        <p className="independent-context-hint" aria-live="polite">{blockedReason || (imageModel?.model.pricePerImage === undefined ? '费用以供应商账单为准。' : `单张预计 $${imageModel.model.pricePerImage.toFixed(3)}`)}</p>
      </section>
      <section className="independent-card" aria-labelledby="independent-result">
        <header className="independent-result-heading"><h2 className="workspace-panel-title" id="independent-result" ref={resultHeading} tabIndex={-1}>图片预览</h2>{selected && <span className="independent-state-badge" data-status={selected.status}>{statusLabel[selected.status]}</span>}</header>
        {shownImage ? <img className="independent-preview" src={shownImage.url} alt={selected!.input.prompt.slice(0,100)} onError={() => setMissingImageId(selected!.id)} /> : <div className="independent-empty" data-status={selected?.status ?? 'empty'} role="status">
          {selected?.status === 'running' ? <LoaderCircle size={26} aria-hidden="true" /> : selected ? <CircleAlert size={24} aria-hidden="true" /> : <Images size={24} aria-hidden="true" />}
          <strong>{!selected ? '还没有生成图片' : selected.status === 'running' ? '正在生成本张图片' : selected.status === 'unknown' ? '需要核对原任务' : selected.status === 'failed' ? '本次未生成图片' : '无法打开本地图片'}</strong>
          <p>{!selected ? '填写提示词并确认生成后，图片会显示在这里。' : selected.status === 'running' ? '可以先离开此页，返回后查看结果。' : selected.status === 'unknown' ? '先核对结果，不会再次提交或扣费。' : selected.status === 'failed' ? '请查看下方原因，再决定是否重新生成。' : '请检查文件是否被移动或删除。系统不会自动重画。'}</p>
        </div>}
        {selected && <div className="independent-result-info">
          <p className="independent-prompt">{selected.input.prompt}</p>
          <small>{selected.input.model} · {selected.input.ratio}{selected.style ? ` · ${selected.style.name} V${selected.style.version}` : ''}</small>
          {selected.error && <p className="independent-inline-error">{selected.error}</p>}
          {selected.status === 'unknown' && !selected.remoteTaskId && <p className="form-hint">未取得任务编号，请先到供应商后台核对生成记录和账单。</p>}
          <div className="independent-actions">
            {selected.status === 'unknown' && selected.remoteTaskId && <button className="button secondary compact" disabled={busy} onClick={() => void run(async () => update(await studio.recheckIndependent(selected.id)))}>查询已有结果</button>}
            {selected.status === 'unknown' && <button className="button ghost compact" disabled={busy} onClick={() => void (async () => {
              if (await askOnce({title:'已在供应商核对？',message:'只有确认原请求未生成且未扣费，才可标记。此操作不会提交任何新请求。',confirmLabel:'确认原请求未提交'})) await run(async () => update(await studio.confirmIndependentNotSubmitted(selected.id)))
            })()}>我已核对未提交</button>}
            {shownImage && <button className="button ghost compact" disabled={busy} onClick={() => void run(async () => {
              const result = await studio.downloadIndependent(selected.id)
              if (!result.canceled) setNotice('PNG 已保存')
            })}><Download size={15}/>保存 PNG</button>}
            {shownImage && <button className="button secondary compact" disabled={busy} onClick={() => { setArticleId(''); setKind('inline'); setReuseJob(selected) }}><Plus size={15}/>复用到文章</button>}
          </div>
        </div>}
      </section>
    </div>
    {jobs.length > 0 && <section className="independent-card independent-history" aria-label="生图历史"><h2 className="workspace-panel-title">生图历史</h2><ul>{jobs.map(job => <li key={job.id}><button className="button ghost" aria-pressed={selected?.id === job.id} onClick={() => setSelectedId(job.id)}>{job.image && <img src={job.image.url} alt="" loading="lazy"/>}<span>{job.input.prompt}<small>{statusLabel[job.status]} · {new Date(job.createdAt).toLocaleString()}</small></span></button></li>)}</ul></section>}
    {reuseJob && <ModalBase open titleId="independent-reuse-title" className="studio-dialog" onClose={() => { if (!busy) setReuseJob(undefined) }} scrollBody>
      <header><h2 id="independent-reuse-title">复用到文章</h2></header>
      <p className="independent-intro">添加为候选图，不改正文或现有封面。</p>
      {reuseJob.image && <div className="independent-reuse-image"><img src={reuseJob.image.url} alt="" /><span>{reuseJob.input.prompt}</span></div>}
      <div className="field"><span className="field-label">目标文章</span><ArticlePicker value={articleId} onChange={setArticleId} disabled={busy}/></div>
      <label className="field"><span>图片用途</span><Select ariaLabel="图片用途" value={kind} onChange={value => setKind(value as typeof kind)} options={[{value:'inline',label:'正文候选'},{value:'cover',label:'封面候选'}]}/></label>
      {error && <p className="inline-alert" role="alert">{error}</p>}
      <footer className="studio-actions"><button className="button secondary" disabled={busy} onClick={() => setReuseJob(undefined)}>取消</button><button className="button primary" disabled={busy || !articleId} onClick={() => void run(async () => { await studio.reuseIndependent({id:reuseJob.id,articleId,kind}); setReuseJob(undefined); setLastReuse({id:articleId,kind}); setNotice('已添加候选，原图保留。') })}>确认添加</button></footer>
    </ModalBase>}
    {ConfirmPortal}
  </section>
}
