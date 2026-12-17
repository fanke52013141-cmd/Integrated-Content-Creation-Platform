import { useEffect, useState } from 'react'
import { FileUp, LayoutTemplate, Camera, PanelsTopLeft, Images, ArrowUpRight } from 'lucide-react'
import type { ArticleSummary, ProviderSummary } from '../../../shared/contracts'
import type { RouteId } from '../components/Layout'
import type { ToastState } from '../components/Toast'
import { ImportDialog } from '../components/ImportDialog'
import { PendingImport } from '../components/PendingImport'
import { PageHeader } from '../components/PageHeader'
import { SavedVersionGate } from '../components/SavedVersionGate'
import { VisualStudio } from '../components/VisualStudio'
import { IndependentVisualPanel } from '../components/IndependentVisualPanel'
import { useReportWork } from '../active-work'
import { useSelectedArticle } from '../hooks/useSelectedArticle'
import { errorMessage, markdownTitle } from '../lib'

interface VisualsPageProps {
  providers: ProviderSummary[]
  onNavigate(route: RouteId, params?: Record<string, string>): void
  focusArticleId?: string
  initialMode?: string
  showToast(toast: ToastState): void
}

export function VisualsPage({ providers, onNavigate, focusArticleId, initialMode, showToast }: VisualsPageProps): React.JSX.Element {
  const routeMode = initialMode === 'independent' ? 'independent' : initialMode === 'article' || focusArticleId ? 'article' : 'independent'
  const [mode, setMode] = useState<'article' | 'independent'>(routeMode)
  useEffect(() => { setMode(routeMode) }, [routeMode, focusArticleId])
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [articleId, setArticleId] = useState(focusArticleId ?? '')
  const [importOpen, setImportOpen] = useState(false)
  const [styleLibraryRequest,setStyleLibraryRequest] = useState(0)
  const [importedPlanId, setImportedPlanId] = useState('')
  const { article: selected, error: selectionError } = useSelectedArticle(articleId, articles)

  useReportWork(mode === 'article' && selected ? {
    articleId: selected.id,
    title: markdownTitle(selected.rawMarkdown),
    accountId: selected.accountId,
    versionCount: selected.versionCount,
    status: selected.status,
    savedMarkdown: selected.rawMarkdown,
    currentVersionId: selected.currentVersionId
  } : {}, 'visuals')

  const refresh = async (): Promise<void> => {
    const { items } = await window.moliu.articles.listSummaries({ limit: 30 })
    setArticles(items)
    setArticleId(current => current || items.find(article => article.status === 'locked')?.id || items[0]?.id || '')
  }

  useEffect(() => {
    if (focusArticleId) setArticleId(focusArticleId)
  }, [focusArticleId])
  useEffect(() => { void refresh().catch(error => showToast({ type: 'error', message: errorMessage(error) })) }, [])

  return (
    <div className="page visuals-page">
      <PageHeader
        title="配图与图文"
        actions={<>
          <PendingImport stage="visual-plan" onCompleted={({ articleId, materialId }) => {
            setMode('article')
            setArticleId(articleId)
            setImportedPlanId(materialId)
            void refresh().catch(error => showToast({ type: 'error', message: errorMessage(error) }))
          }} />
          {mode === 'article' && articleId && <>
            <button className="button secondary" onClick={() => setImportOpen(true)}><FileUp size={16} />导入方案</button>
            <button className="button secondary" onClick={() => onNavigate('layouts', { articleId })}><LayoutTemplate size={16} />去排版</button>
          </>}
        </>}
      />
      <nav className="visual-entry-grid" aria-label="配图与图文模式">
        <button type="button" className="visual-entry" aria-pressed={mode === 'independent'} onClick={() => setMode('independent')}><Camera size={17} /><span><strong>独立生图</strong><small>直接生成，保存到图库</small></span></button>
        <button type="button" className="visual-entry" aria-pressed={mode === 'article'} onClick={() => setMode('article')}><Images size={17} /><span><strong>文章配图</strong><small>按正文规划、生成和插图</small></span></button>
        <button type="button" className="visual-entry" aria-label="文章转图文" onClick={() => onNavigate('publishing', { platform: 'xiaohongshu', cardIntent: 'article', ...(mode === 'article' && selected ? {articleId: selected.id, articleVersionId: selected.currentVersionId} : {}) })}><PanelsTopLeft size={17} /><span><strong>文章转图文</strong><small>前往图文卡片工作台</small></span><ArrowUpRight className="visual-entry-arrow" size={15} aria-hidden="true" /></button>
      </nav>
      <div hidden={mode !== 'independent'}><IndependentVisualPanel active={mode === 'independent'} onOpenArticle={(id,kind) => kind === 'cover'
        ? onNavigate('publishing', { articleId: id, platform: 'wechat' })
        : onNavigate('articles', { articleId: id })} providers={providers} onConfigure={() => onNavigate('providers')} onManageStyles={() => { setMode('article'); setStyleLibraryRequest(value => value + 1) }} /></div>
      <div hidden={mode !== 'article'}>
      {selectionError && <p className="inline-alert" role="alert">{selectionError}</p>}
      <SavedVersionGate article={selected} onSaved={refresh} onNavigate={onNavigate} />
      <VisualStudio styleLibraryRequest={styleLibraryRequest} article={selected ?? null} articleId={articleId} importedPlanId={importedPlanId} onArticleChange={setArticleId} providers={providers} onApplied={refresh} onPreviewApplied={versionId => onNavigate('publishing', { articleId, articleVersionId: versionId, platform: 'wechat' })} />
      <ImportDialog
        open={importOpen}
        kind="visual-plan"
        associations={{ articleId }}
        onClose={() => setImportOpen(false)}
        onImported={result => {
          if (result.created[0]) setImportedPlanId(result.created[0].id)
          void refresh().catch(error => showToast({ type: 'error', message: errorMessage(error) }))
        }}
        showToast={showToast}
      />
      </div>
    </div>
  )
}
