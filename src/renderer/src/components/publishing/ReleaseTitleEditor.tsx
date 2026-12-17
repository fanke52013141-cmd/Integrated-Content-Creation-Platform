import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Sparkles } from 'lucide-react'
import type { Article, GenerateTitlesDigestResult, ProviderSummary, PublishFormDraft } from '../../../../shared/contracts'
import { automaticDigest } from '../../../../shared/publish-digest'
import { errorMessage } from '../../lib'
import { availableModels, decodeModelTarget, encodeModelTarget, useModelTarget } from '../../lib/models'
import { Select } from '../Select'

export function ReleaseTitleEditor({ article, originalTitle, form, reviewTitle, reviewDigest, disabled, providers, update, onSync }: {
  article: Article
  originalTitle: string
  form: PublishFormDraft
  reviewTitle: boolean
  reviewDigest: boolean
  disabled: boolean
  providers: ProviderSummary[]
  update(patch: Partial<PublishFormDraft>): boolean
  onSync(): void
}): React.JSX.Element {
  const models = availableModels(providers)
  const [model, setModel] = useModelTarget(models, undefined, 'article.titles-digest')
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<GenerateTitlesDigestResult>()
  const [error, setError] = useState('')
  const [edits, setEdits] = useState<Record<number, string>>({})
  const title = form.publishTitle?.trim() || originalTitle
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const generate = async () => {
    const target = decodeModelTarget(model)
    if (!target || busy || disabled) return
    setBusy(true); setError('')
    try {
      const result = await window.moliu.articles.generateTitles({
        articleId: article.id, baseMarkdown: article.rawMarkdown, providerId: target.providerId, model: target.modelId
      })
      const latest = await window.moliu.articles.getSummary(article.id)
      if (!active.current) return
      if (!latest || latest.currentVersionId !== article.currentVersionId || latest.hasWorkDraft) throw new Error('正文有新修改，请重新预览后再生成')
      setResults(result)
      setEdits({})
    } catch (reason) { if (active.current) setError(errorMessage(reason)) }
    finally { if (active.current) setBusy(false) }
  }
  return <div className="release-titles">
    <label className="field">
      <span>发布标题 <small className="micro-copy">{title.length}/32</small></span>
      <input name="publishTitle" aria-label="发布标题" disabled={disabled} value={form.publishTitle ?? ''}
        onChange={event => update({ publishTitle: event.target.value })} placeholder={originalTitle || '输入公众号标题'}
        aria-invalid={title.length > 32 || undefined} />
    </label>
    <div className="release-field-note">
      <span>正文标题：{originalTitle}</span>
      {form.publishTitle?.trim() && title !== originalTitle && <>
        <button type="button" className="text-button" disabled={disabled} onClick={() => update({ publishTitle: '' })}>沿用原题</button>
        <button type="button" className="text-button" disabled={disabled || title.length > 32} onClick={onSync}>同步到正文标题</button>
      </>}
    </div>
    {title.length > 32 && <span className="inline-alert" role="alert">发布标题超过 32 字，请在上方精简，正文标题不变。</span>}
    {reviewTitle && <div className="inline-alert" role="alert">
      正文已更新，请复核发布标题。
      <button className="text-button" disabled={disabled} onClick={() => update({ publishTitle: form.publishTitle })}>沿用此标题</button>
    </div>}
    <label className="field"><span>摘要 <small className="micro-copy">{form.digest.length}/120</small></span>
      <textarea rows={3} name="digest" aria-label="摘要" disabled={disabled} value={form.digest}
        onChange={event => update({ digest: event.target.value })} aria-invalid={form.digest.length > 120 || undefined} />
    </label>
    {reviewDigest && <div className="inline-alert" role="alert">
      正文已更新，请复核摘要。
      <button className="text-button" disabled={disabled} onClick={() => update({ digest: form.digest })}>沿用此摘要</button>
      <button className="text-button" disabled={disabled} onClick={() => update({ digest: automaticDigest(article.rawMarkdown), digestSource: 'auto' })}>使用当前正文摘要</button>
    </div>}
    {models.length > 0 && <div className="release-ai-row">
      <Select ariaLabel="标题模型" value={model} onChange={setModel} disabled={disabled || busy} placeholder="选择模型"
        options={models.map(({ provider, model: item }) => ({ value: encodeModelTarget(provider.id, item.modelId), label: item.displayName, hint: provider.displayName }))} />
      <button className="button secondary compact" disabled={disabled || !model || busy} onClick={() => void generate()}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}{busy ? '生成中…' : '生成标题与摘要'}
      </button>
    </div>}
    {error && <span role="alert" className="inline-alert">{error}</span>}
    {results && <div className="release-suggestions">
      <div><strong>标题工坊 · 正文 V{article.versionCount}</strong><button type="button" className="text-button" onClick={() => setResults(undefined)}>收起候选</button></div>
      {results.titles.map((item, i) => {
        const value = edits[i] ?? item.text
        return <div className="release-candidate" key={item.text}>
          <span>{item.style}{item.reason ? ' · ' + item.reason : ''}</span>
          <textarea rows={2} aria-label={'候选标题 ' + (i + 1)} value={value} disabled={disabled}
            onChange={event => setEdits({ ...edits, [i]: event.target.value.replace(/[\r\n]/g, ' ') })} />
          <div><small>{value.trim().length > 32 ? '超出 32 字，请先精简' : value.trim().length + '/32'}</small>
            <button type="button" className="text-button" disabled={disabled || !value.trim() || value.trim().length > 32}
              onClick={() => update({ publishTitle: value.trim() })}>采用为发布标题</button>
          </div>
        </div>
      })}
      {results.digest && <div className="release-candidate"><p>{results.digest}</p>
        <button className="text-button" type="button" disabled={disabled} onClick={() => update({ digest: results.digest })}>采用摘要</button>
      </div>}
    </div>}
  </div>
}
