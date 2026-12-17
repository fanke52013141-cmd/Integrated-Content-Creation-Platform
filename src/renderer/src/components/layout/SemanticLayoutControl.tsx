import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { Article, ArticleLayout, LayoutPlan, PromptModelBinding, ProviderSummary } from '../../../../shared/contracts'
import {
  ANNOTATION_OPTIONS, editLayoutAnnotations, isAnnotationKind, layoutParagraphs, mergeLayoutSuggestions
} from '../../../../shared/layout-annotations'
import { boundLayoutModel } from '../../../../shared/model-options'
import { errorMessage } from '../../lib'
import { Select } from '../Select'
import type { ToastState } from '../Toast'

interface SemanticLayoutProps {
  article: Article
  /** 发布页直接使用保存的排版稿；排版页使用实时草稿和已有的逐段编辑器。 */
  layout?: ArticleLayout
  draftPlan?: LayoutPlan
  providers: ProviderSummary[]
  disabled: boolean
  onApply(plan: LayoutPlan | undefined): Promise<void>
  showToast(toast: ToastState): void
}

export function SemanticLayoutControl({
  article, layout, draftPlan, providers, disabled, onApply, showToast
}: SemanticLayoutProps): React.JSX.Element {
  const plan = layout?.layoutConfigSnapshot?.plan ?? draftPlan
  const version = article.currentVersionId
  const annotations = plan?.annotations
  const items = annotations?.items ?? []
  const locked = new Set([...items.map(item => item.startLine), ...(annotations?.ignoredStartLines ?? [])])
  const stale = Boolean((layout && (layout.articleId !== article.id || layout.articleVersionId !== version || layout.platform !== 'wechat'))
    || (annotations && annotations.articleVersionId !== version))
  const paragraphs = useMemo(() => layoutParagraphs(article.rawMarkdown), [article.rawMarkdown])
  const hasCandidates = paragraphs.some(item => item.semantic && !locked.has(item.startLine))
  const [binding, setBinding] = useState<PromptModelBinding | null>()
  const [bindingError, setBindingError] = useState(false)
  const [busy, setBusy] = useState(false)
  const session = useRef(0)
  const model = boundLayoutModel(providers, binding)

  useEffect(() => {
    let active = true
    void window.moliu.prompts.list().then(prompts => {
      if (active) setBinding(prompts.find(prompt => prompt.key === 'layout.plan')?.modelBinding ?? null)
    }).catch(() => { if (active) setBindingError(true) })
    return () => { active = false }
  }, [])

  // 切稿、换版或开始交付后，迟到的标签不能覆盖新预览；改变模板本身不调用模型。
  useLayoutEffect(() => {
    setBusy(false)
    return () => { session.current++ }
  }, [article.id, version, layout?.id, draftPlan, disabled])

  const blocked = stale || busy || disabled

  async function apply(next: LayoutPlan | undefined): Promise<boolean> {
    if (blocked) return false
    const turn = session.current
    setBusy(true)
    try {
      await onApply(next)
      return true
    } catch (error) {
      showToast({ type: 'warning', message: '未更新排版，已保留原预览。' + errorMessage(error) })
      return false
    } finally {
      if (turn === session.current) setBusy(false)
    }
  }

  async function suggest(): Promise<void> {
    if (blocked || !model || !hasCandidates || items.length >= 50) return
    const turn = session.current
    setBusy(true)
    try {
      const result = await window.moliu.layouts.generatePlan({
        articleId: article.id, expectedArticleVersionId: version, platform: 'wechat', semanticOnly: true,
        providerId: model.provider.id, model: model.model.modelId, excludeStartLines: [...locked]
      })
      if (turn !== session.current) return
      if (!result.semanticOnly || !result.extractionMatched || !result.suggestedAnnotations?.items.length) {
        showToast({
          type: result.semanticOnly && result.extractionMatched ? 'info' : 'warning',
          message: result.warnings[0] ?? (result.semanticOnly ? '没有适合新增标注的段落，已保留当前排版。' : '当前版本不支持智能标注，已保留当前排版。')
        })
        return
      }
      const next = mergeLayoutSuggestions(version, annotations, result.suggestedAnnotations)
      const count = next.items.length - items.length
      if (count <= 0) return
      // 只接受建议列表，不使用模型返回的 plan；手工配图、模板和正文始终不变。
      if (await apply({ ...(plan ?? { insertions: [] }), annotations: next })) {
        const skipped = result.suggestedAnnotations.items.length - count
        const notice = [...result.warnings, ...(skipped ? ['保留已有标注，跳过 ' + skipped + ' 条。'] : [])].join(' ')
        showToast({ type: notice ? 'warning' : 'success', message: '已标注 ' + count + ' 段，原文未改动。' + notice })
      }
    } catch (error) {
      if (turn === session.current) {
        showToast({ type: 'warning', message: '未应用智能标注，当前排版仍可用。' + errorMessage(error) })
      }
    } finally {
      if (turn === session.current) setBusy(false)
    }
  }

  function update(startLine: number, kind?: string): void {
    if (!plan || !annotations || (kind && !isAnnotationKind(kind))) return
    const next = items.flatMap(item => {
      if (item.startLine !== startLine) return [item]
      return kind && isAnnotationKind(kind) ? [{ ...item, kind }] : []
    })
    void apply({ ...plan, annotations: editLayoutAnnotations(annotations, next) })
  }

  const extras = plan && (plan.insertions.length || plan.leadIn || plan.closing || plan.coverAssetFileName)
  const hint = bindingError ? '无法读取模型设置，仍可使用基础排版。'
    : binding === undefined ? '正在读取排版模型…'
      : !model ? '未绑定可用模型，可直接使用基础排版。'
        : !hasCandidates ? '没有待标注的普通正文。'
          : items.length >= 50 ? '已达 50 条段落标注上限。' : ''

  return <div className="semantic-layout-control">
    <div className="layout-style-actions">
      <button type="button" className="button secondary compact" onClick={() => void suggest()}
        disabled={blocked || !model || !hasCandidates || items.length >= 50}
        title={model ? '仅向 ' + model.model.displayName + ' 发送未处理的正文段落，不改写原文。' : hint}>
        <Sparkles size={14} />{busy ? '处理中…' : locked.size ? 'AI 补标剩余段落' : 'AI 标注'}
      </button>
      {Boolean(locked.size) && <button className="button ghost compact" type="button" disabled={blocked}
        onClick={() => void apply(extras ? { ...plan!, annotations: undefined } : undefined)}>
        {extras ? '重置段落标注' : '恢复基础排版'}
      </button>}
    </div>
    {hint && !stale && <small className="micro-copy">{hint}</small>}
    {layout && annotations && items.length > 0 && !stale && <details>
      <summary>调整标注 · {items.length} 段</summary>
      <ol className="semantic-labels">
        {items.map(item => {
          const index = paragraphs.findIndex(p => p.startLine === item.startLine)
          const text = paragraphs[index]?.displayText ?? ''
          const name = '第 ' + (index + 1) + ' 段'
          return <li key={item.startLine}>
            <span className="semantic-excerpt" title={text}>{name} · {text}</span>
            <Select ariaLabel={name + '标注类型'} disabled={blocked} options={ANNOTATION_OPTIONS}
              value={item.kind} onChange={kind => update(item.startLine, kind)} />
            <button className="button ghost compact" type="button" disabled={blocked}
              aria-label={'移除' + name + '标注'} onClick={() => update(item.startLine)}>移除</button>
          </li>
        })}
      </ol>
    </details>}
  </div>
}
