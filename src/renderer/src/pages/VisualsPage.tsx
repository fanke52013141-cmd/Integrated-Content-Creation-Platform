import { useEffect, useState } from 'react'
import { FileUp, LayoutTemplate } from 'lucide-react'
import type { ArticleSummary, ProviderSummary } from '../../../shared/contracts'
import type { RouteId } from '../components/Layout'
import type { ToastState } from '../components/Toast'
import { ImportDialog } from '../components/ImportDialog'
import { PendingImport } from '../components/PendingImport'
import { PageHeader } from '../components/PageHeader'
import { SavedVersionGate } from '../components/SavedVersionGate'
import { VisualStudio } from '../components/VisualStudio'
import { useReportWork } from '../active-work'
import { useSelectedArticle } from '../hooks/useSelectedArticle'
import { errorMessage, markdownTitle } from '../lib'

interface VisualsPageProps {
  providers: ProviderSummary[]
  onNavigate(route: RouteId, params?: Record<string, string>): void
  focusArticleId?: string
  showToast(toast: ToastState): void
}

export function VisualsPage({ providers, onNavigate, focusArticleId, showToast }: VisualsPageProps): React.JSX.Element {
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [articleId, setArticleId] = useState(focusArticleId ?? '')
  const [importOpen, setImportOpen] = useState(false)
  const [importedPlanId, setImportedPlanId] = useState('')
  const { article: selected, error: selectionError } = useSelectedArticle(articleId, articles)

  useReportWork(selected ? {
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
        title="智能配图"
        actions={<>
          <PendingImport stage="visual-plan" onCompleted={({ articleId, materialId }) => {
            setArticleId(articleId)
            setImportedPlanId(materialId)
            void refresh().catch(error => showToast({ type: 'error', message: errorMessage(error) }))
          }} />
          {articleId && <>
            <button className="button secondary" onClick={() => setImportOpen(true)}><FileUp size={16} />导入方案</button>
            <button className="button secondary" onClick={() => onNavigate('layouts', { articleId })}><LayoutTemplate size={16} />去排版</button>
          </>}
        </>}
      />
      {selectionError && <p className="inline-alert" role="alert">{selectionError}</p>}
      <SavedVersionGate article={selected} onSaved={refresh} onNavigate={onNavigate} />
      <VisualStudio article={selected ?? null} articleId={articleId} importedPlanId={importedPlanId} onArticleChange={setArticleId} providers={providers} onApplied={refresh} onOpenLayout={id => onNavigate('layouts', { articleId: id })} />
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
  )
}
