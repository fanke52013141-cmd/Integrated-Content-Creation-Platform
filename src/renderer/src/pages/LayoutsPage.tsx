import { NumberInput } from '../components/NumberInput'
import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Code2, Copy, FileDown, FileText, FileUp, ImageDown, Moon, Save, Smartphone, Sparkles, Trash2, X } from 'lucide-react'
import type { AccountLayoutTemplate, AccountLayoutVersion, AccountProfileSummary, LayoutPreviewResult, LayoutStyleConfig, ArticleGenre, ArticleLayout, ArticleSummary, LayoutGenreInfo, LayoutPlan, LayoutParagraphAnnotation, LayoutPlatform, LayoutThemeInfo, ProviderSummary, SkillRoundTrace } from '../../../shared/contracts'
import type { RouteId } from '../components/Layout'
import type { ToastState } from '../components/Toast'
import { useSelectedArticle } from '../hooks/useSelectedArticle'
import { ArticlePicker } from '../components/ArticlePicker'
import { Select } from '../components/Select'
import { ImportDialog } from '../components/ImportDialog'
import { PageHeader } from '../components/PageHeader'
import { SourceBadge } from '../components/SourceBadge'
import { EmptyState } from '../components/EmptyState'
import { useConfirm } from '../components/useConfirm'
import { errorMessage, formatDate, markdownTitle, NEED_ARTICLE_MESSAGE } from '../lib'
import { isRecentlyUsedTheme, orderThemesByRecency, resolveLayoutSelection } from '../../../shared/creation-state'
import { useReportWork } from '../active-work'
import { useWorkDraft } from '../hooks/useWorkDraft'
import { SavedVersionGate } from '../components/SavedVersionGate'
import { LayoutStyleFields } from '../components/layout/LayoutStyleFields'
import { LayoutParagraphAnnotations } from '../components/layout/LayoutParagraphAnnotations'
import { ThemeGallery } from '../components/layout/ThemeGallery'
import { FlowPreviewFrame } from '../components/layout/FlowPreviewFrame'
import { WechatCompatibilityReport } from '../components/layout/WechatCompatibilityReport'
import { layoutPreviewDocument } from '../components/layout/preview-document'
import { DEFAULT_STYLE_CONFIG, normalizeStyleConfig, sameStyleConfig } from '../../../shared/layout-config'
import { WECHAT_LAYOUT_SAMPLE_OPTIONS } from '../../../shared/wechat-layout-samples'
import { contrastRatio, ensureDarkSafeAccent } from '../../../shared/render-measure'
import { availableModels, decodeModelTarget, encodeModelTarget, useModelTarget } from '../lib/models'

const platformNames: Record<LayoutPlatform, string> = { wechat: '微信公众号', xiaohongshu: '小红书（旧版）', web: '通用网页' }
/** 排版页专注长文排版（公众号 / 通用网页）；小红书与小绿书统一归口到发布管理图文工作区 */
const selectablePlatforms: LayoutPlatform[] = ['wechat', 'web']

/** 文章类型的中文名。用于把主题的 suitedFor（英文 id）显示为可读文字 */
const genreLabels: Record<ArticleGenre, string> = {
  tutorial: '教程攻略',
  analysis: '深度分析',
  narrative: '叙事随笔',
  professional: '专业科技',
  listicle: '清单盘点'
}
const platformHints: Record<LayoutPlatform, string> = { wechat: '可直接推送草稿箱', xiaohongshu: '纯文本，复制使用', web: '通用网页样式' }
/** 各平台标题字数上限（0 = 不限） */
const titleLimits: Record<LayoutPlatform, number> = { wechat: 32, xiaohongshu: 20, web: 0 }


export function LayoutsPage({ onNavigate, focusArticleId, showToast }: {
  onNavigate(route: RouteId, params?: Record<string, string>): void
  focusArticleId?: string
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [accounts, setAccounts] = useState<AccountProfileSummary[]>([])
  const [layouts, setLayouts] = useState<ArticleLayout[]>([])
  const [themes, setThemes] = useState<LayoutThemeInfo[]>([])
  const [accountLayout, setAccountLayout] = useState<AccountLayoutVersion | null>(null)
  const [accountLayoutVersions, setAccountLayoutVersions] = useState<AccountLayoutVersion[]>([])
  const [accountTemplates, setAccountTemplates] = useState<AccountLayoutTemplate[]>([])
  const [chosenTemplateId, setChosenTemplateId] = useState('')
  const [collections, setCollections] = useState<import('../../../shared/contracts').LayoutCollection[]>([])
  const [collectionId, setCollectionId] = useState('')
  const [collectionName, setCollectionName] = useState('')
  const [collectionTemplateId, setCollectionTemplateId] = useState('')
  const [collectionBusy, setCollectionBusy] = useState(false)
  const [annotationSuggestions, setAnnotationSuggestions] = useState<LayoutPlan['annotations']>()
  const [styleConfig, setStyleConfig] = useState<LayoutStyleConfig>(DEFAULT_STYLE_CONFIG)
  const [customCss, setCustomCss] = useState('')
  const [accountLayoutLoading, setAccountLayoutLoading] = useState(false)
  const [articleId, setArticleId] = useState('')
  const [platform, setPlatform] = useState<LayoutPlatform>('wechat')
  /** 暗色预览：模拟微信暗黑模式的底色，检查主题在暗色下的可读性（近似模拟） */
  const [darkPreview, setDarkPreview] = useState(false)
  const [themeId, setThemeId] = useState('editorial')
  /** 文章类型。选中后自动推荐主题，把"选色块"变成"选内容类型" */
  const [genre, setGenre] = useState<ArticleGenre | ''>('')
  const [genres, setGenres] = useState<LayoutGenreInfo[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const [plan, setPlan] = useState<LayoutPlan | null>(null)
  const [annotationDraft, setAnnotationDraft] = useState<(NonNullable<LayoutPlan['annotations']> & { articleId: string }) | null>(null)
  const [annotationEpoch, setAnnotationEpoch] = useState(0)
  const [planMeta, setPlanMeta] = useState<{ extractionMatched: boolean; warnings: string[]; paragraphCount: number; skillTrace?: SkillRoundTrace[] } | null>(null)
  const [planBusy, setPlanBusy] = useState(false)
  const [planEnabled, setPlanEnabled] = useState(true)
  const [useLayoutSkill, setUseLayoutSkill] = useState(true)
  const [livePreview, setLivePreview] = useState<LayoutPreviewResult | null>(null)
  const [livePreviewError, setLivePreviewError] = useState('')
  const [showLivePreview, setShowLivePreview] = useState(true)
  const [showingSamplePreview, setShowingSamplePreview] = useState(false)
  const [sampleChoice, setSampleChoice] = useState('standard')
  const [samplePreview, setSamplePreview] = useState<LayoutPreviewResult | null>(null)
  const [samplePreviewLoading, setSamplePreviewLoading] = useState(false)

  // 选中态始终限定在当前文章的排版稿集合内：切文章不会出现侧栏是 B、预览是 A
  const effectiveSelectedId = useMemo(() => resolveLayoutSelection(layouts, articleId, selectedId), [layouts, articleId, selectedId])
  const selected = layouts.find((item) => item.id === effectiveSelectedId)
  const articleLayouts = useMemo(() => layouts.filter((item) => item.articleId === articleId), [layouts, articleId])
  // 暗色安全兜底（批次 7）：暗色预览时若用户强调色在 #191919 上对比不足，计算安全变体仅用于预览并提示；正式排版稿不变
  const darkAccent = useMemo(() => {
    if (!darkPreview || !styleConfig.accentColor) return null
    const safe = ensureDarkSafeAccent(styleConfig.accentColor)
    return safe.adjusted ? { from: styleConfig.accentColor, to: safe.color, contrast: safe.contrast, original: contrastRatio(styleConfig.accentColor, '#191919') } : null
  }, [darkPreview, styleConfig.accentColor])
  const { article, error: selectionError } = useSelectedArticle(articleId, articles)
  const articleHasImages = Boolean(article?.rawMarkdown && /!\[[^\]]*\]\([^)]+\)/.test(article.rawMarkdown))
  const articleAnnotations = annotationDraft?.articleId === articleId ? annotationDraft : null
  const annotationsStale = Boolean(articleAnnotations?.items.length && article && articleAnnotations.articleVersionId !== article.currentVersionId)
  const selectedAnnotations = selected?.layoutConfigSnapshot?.plan?.annotations
  const accountName = accounts.find((item) => item.id === article?.accountId)?.name
  const chosenTemplate = accountTemplates.find(template => template.id === chosenTemplateId && template.themeId === themeId
    && (template.customCss ?? '') === customCss && sameStyleConfig(template.styleConfig, styleConfig))
  const usesAccountLayout = (accountLayout?.themeId ?? 'editorial') === themeId && (accountLayout?.customCss ?? '') === customCss
    && sameStyleConfig(accountLayout?.styleConfig ?? DEFAULT_STYLE_CONFIG, styleConfig)
  const selectedThemeName = themes.find((item) => item.id === themeId)?.name ?? themeId
  /**
   * 最近使用主题（阶段五 6.1）：当前文章历史排版稿 → 全部排版稿 → 账号默认版式兜底。
   * "最近使用"的语义是刚用过的主题，账号绑定是"默认值"而非最近行为，放在兜底位；
   * 数据列表按创建时间倒序返回，天然"新→旧"；排序只作用于下拉展示层。
   */
  const recentThemeIds = useMemo(() => [
    ...articleLayouts.map(item => item.themeId),
    ...layouts.map(item => item.themeId),
    accountLayout?.themeId
  ], [accountLayout?.themeId, articleLayouts, layouts])
  const orderedThemes = useMemo(() => orderThemesByRecency(themes, recentThemeIds), [themes, recentThemeIds])

  const workDraft = useWorkDraft(article?.id ?? '', article?.rawMarkdown ?? '', article?.currentVersionId ?? '')
  const needsSavedVersion = workDraft.dirty || workDraft.status !== 'saved'
  useReportWork(article ? {
    articleId: article.id,
    title: markdownTitle(article.rawMarkdown),
    accountId: article.accountId,
    versionCount: article.versionCount,
    status: article.status, savedMarkdown: article.rawMarkdown, currentVersionId: article.currentVersionId
  } : {}, 'layouts')

  const refresh = async (): Promise<void> => {
    const [nextArticles, nextLayouts, nextAccounts] = await Promise.all([window.moliu.articles.listSummaries({ limit: 30 }).then(result => result.items), window.moliu.layouts.list(), window.moliu.accounts.list()])
    setArticles(nextArticles)
    setLayouts(nextLayouts)
    setAccounts(nextAccounts)
    setArticleId((current) => {
      if (current) return current
      if (focusArticleId) return focusArticleId
      const locked = nextArticles.find((item) => item.status === 'locked')
      return locked?.id ?? nextArticles[0]?.id ?? ''
    })
    setSelectedId((current) => nextLayouts.some((item) => item.id === current) ? current : nextLayouts[0]?.id ?? '')
  }

  /**
   * 把受控的选中 ID 也立即收敛到新文章，不能只依赖渲染时的派生值。
   * 这样后续删除、发布等操作即使新增回调，也不会意外沿用上一篇文章的 ID。
   */
  const selectArticle = (nextArticleId: string): void => {
    setShowingSamplePreview(false)
    setArticleId(nextArticleId)
    setSelectedId((current) => resolveLayoutSelection(layouts, nextArticleId, current))
  }

  useEffect(() => { void refresh().catch((error) => showToast({ type: 'error', message: errorMessage(error) })) }, [focusArticleId])
  useEffect(() => { if (focusArticleId) setArticleId(focusArticleId) }, [focusArticleId])
  useEffect(() => {
    void window.moliu.layouts.themes().then(setThemes).catch(() => undefined)
    void window.moliu.layouts.genres().then(setGenres).catch(() => undefined)
    void window.moliu.providers.list().then(setProviders).catch(() => undefined)
  }, [])

  const models = useMemo(() => availableModels(providers), [providers])
  const [planModelTarget, setPlanModelTarget] = useModelTarget(models, 'moliu:stage-model:layout-plan', 'layout.plan')

  // 方案与文章绑定：换文章就清空，避免把上一篇的插入点带到下一篇
  useEffect(() => {
    setPlan(null)
    setPlanMeta(null)
    setAnnotationDraft(null)
    setAnnotationSuggestions(undefined)
  }, [articleId])

  const generatePlan = async (): Promise<void> => {
    if (!articleId || planBusy) return
    const target = decodeModelTarget(planModelTarget)
    if (!target || !models.some(({ provider, model }) => provider.id === target.providerId && model.modelId === target.modelId)) {
      showToast({ type: 'error', message: '请先选择可用的文本模型' })
      return
    }
    setPlanBusy(true)
    try {
      const result = await window.moliu.layouts.generatePlan({
        articleId,
        providerId: target.providerId,
        model: target.modelId,
        useSkill: useLayoutSkill,
        ...(themeId !== 'custom' && themeId ? { userThemeId: themeId } : {})
      })
      setPlan(result.plan)
      setAnnotationSuggestions(result.suggestedAnnotations)
      setPlanMeta({ extractionMatched: result.extractionMatched, warnings: result.warnings, paragraphCount: result.paragraphCount, skillTrace: result.skillTrace })
      setPlanEnabled(true)
      if (!chosenTemplate && !accountLayout && result.plan.recommendedThemeId) {
        const recommendedThemeId = result.plan.recommendedThemeId
        setThemeId(current => current === themeId ? recommendedThemeId : current)
      }
      const dropped = result.warnings.length
      showToast(result.extractionMatched
        ? { type: dropped ? 'warning' : 'success', message: dropped ? `方案已生成，但 ${dropped} 处需注意：${result.warnings[0]}` : 'AI 排版方案已生成，可调整后随排版稿生效' }
        : { type: 'warning', message: '模型未按约定输出方案区块，已保留人工排版模式' })
    } catch (error) {
      showToast({ type: 'error', message: `生成排版方案失败：${errorMessage(error)}` })
    } finally {
      setPlanBusy(false)
    }
  }

  /** 当前主题的完整信息，用于展示"为什么推荐它" */
  useEffect(() => {
    if (!showingSamplePreview) {
      setSamplePreviewLoading(false)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setSamplePreviewLoading(true)
      const sampleId = WECHAT_LAYOUT_SAMPLE_OPTIONS.find(sample => sample.value === sampleChoice)?.value
      void window.moliu.layouts.previewSample({ platform, themeId, styleConfig, customCss: customCss || undefined, sampleId })
        .then((result) => { if (!cancelled) setSamplePreview(result) })
        .catch((error) => {
          if (cancelled) return
          setShowingSamplePreview(false)
          showToast({ type: 'error', message: `标准样稿预览失败：${errorMessage(error)}` })
        })
        .finally(() => { if (!cancelled) setSamplePreviewLoading(false) })
    }, 180)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [showingSamplePreview, platform, themeId, styleConfig, customCss, sampleChoice])
  useEffect(() => {
    let cancelled = false
    setAccountLayout(null)
    setAccountLayoutVersions([])
    setAccountTemplates([])
    setChosenTemplateId('')
    setCollections([])
    setCollectionId('')
    setCollectionName('')
    setCollectionTemplateId('')
    if (!article?.accountId) {
      setAccountLayoutLoading(false)
      setAccountLayoutVersions([])
      setThemeId('editorial')
      setStyleConfig(DEFAULT_STYLE_CONFIG)
      setCustomCss('')
      return () => { cancelled = true }
    }
    setAccountLayoutLoading(true)
    void Promise.all([
      window.moliu.layouts.getAccountDefault(article.accountId, platform),
      window.moliu.layouts.listAccountVersions(article.accountId, platform),
      platform === 'wechat' ? window.moliu.layouts.listAccountTemplates(article.accountId).catch((error) => {
        if (!cancelled) showToast({ type: 'error', message: `读取账号模板失败：${errorMessage(error)}` })
        return []
      }) : [],
      platform === 'wechat' ? window.moliu.layouts.listCollections(article.id) : null
    ])
      .then(([binding, versions, templates, collectionResult]) => {
        if (cancelled) return
        const collection = collectionResult?.collections.find(item => item.id === collectionResult.selectedId)
        const template = templates.find(item => item.id === collection?.templateId)
        const settings = template ?? binding
        setAccountLayout(binding)
        setAccountLayoutVersions(versions)
        setAccountTemplates(templates)
        setCollections(collectionResult?.collections ?? [])
        setCollectionId(collection?.id ?? '')
        setCollectionName(collection?.name ?? '')
        setCollectionTemplateId(collection?.templateId ?? '')
        setChosenTemplateId(template?.id ?? '')
        setThemeId(settings?.themeId ?? 'editorial')
        setStyleConfig(normalizeStyleConfig(settings?.styleConfig))
        setCustomCss(settings?.customCss ?? '')
      })
      .catch((error) => {
        if (!cancelled) showToast({ type: 'error', message: `读取账号默认版式失败：${errorMessage(error)}` })
      })
      .finally(() => { if (!cancelled) setAccountLayoutLoading(false) })
    return () => { cancelled = true }
  }, [article?.id, article?.accountId, platform])

  function useTemplate(id: string): void {
    const template = accountTemplates.find(item => item.id === id)
    if (!template && id !== 'account-default') return
    const chosen = template ?? accountLayout
    setChosenTemplateId(template?.id ?? '')
    setThemeId(chosen?.themeId ?? 'editorial')
    setStyleConfig(normalizeStyleConfig(chosen?.styleConfig))
    setCustomCss(chosen?.customCss ?? '')
  }

  async function selectCollection(id: string): Promise<void> {
    setCollectionBusy(true)
    try {
      await window.moliu.layouts.assignCollection(articleId, id || null)
      const collection = collections.find(item => item.id === id)
      setCollectionId(id)
      setCollectionName(collection?.name ?? '')
      setCollectionTemplateId(collection?.templateId ?? '')
      useTemplate(collection?.templateId ?? 'account-default')
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setCollectionBusy(false) }
  }

  async function saveCollection(update: boolean): Promise<void> {
    setCollectionBusy(true)
    try {
      const item = await window.moliu.layouts.saveCollection({ articleId, collectionId: update ? collectionId : undefined, name: collectionName, templateId: collectionTemplateId || null })
      await window.moliu.layouts.assignCollection(articleId, item.id)
      setCollections(current => [...current.filter(entry => entry.id !== item.id), item])
      setCollectionId(item.id)
      useTemplate(item.templateId ?? 'account-default')
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setCollectionBusy(false) }
  }

  const effectivePlan = useMemo(() => {
    const basePlan = plan && planEnabled ? plan : undefined
    const annotations = platform === 'wechat' && articleAnnotations?.items.length
      ? { articleVersionId: articleAnnotations.articleVersionId, items: articleAnnotations.items }
      : undefined
    return annotations ? { ...(basePlan ?? { insertions: [] }), annotations } : basePlan
  }, [plan, planEnabled, platform, articleAnnotations])

  useEffect(() => {
    setShowLivePreview(true)
  }, [articleId, platform, themeId, styleConfig, customCss, effectivePlan])

  useEffect(() => {
    setLivePreview(null)
    setLivePreviewError('')
    if (!articleId || article?.id !== articleId || accountLayoutLoading || annotationsStale) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void window.moliu.layouts.previewArticle({ articleId, platform, themeId, styleConfig, customCss, plan: effectivePlan })
        .then(result => { if (!cancelled) setLivePreview(result) })
        .catch(error => { if (!cancelled) setLivePreviewError(errorMessage(error)) })
    }, 180)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [articleId, article?.id, article?.currentVersionId, platform, themeId, styleConfig, customCss, effectivePlan, accountLayoutLoading, annotationsStale])

  const create = async (): Promise<void> => {
    if (!articleId || (platform === 'wechat' && annotationsStale)) return
    setBusy(true)
    try {
      const useAccountDefault = Boolean(accountLayout && !chosenTemplate && usesAccountLayout)
      const item = await window.moliu.layouts.create({
        articleId,
        platform,
        ...(platform !== 'xiaohongshu' && !useAccountDefault ? { themeId, styleConfig, customCss } : {}),
        ...(effectivePlan ? { plan: effectivePlan } : {})
      })
      await refresh()
      setSelectedId(item.id)
      setShowLivePreview(false)
      // 平台合规校验结果随排版稿返回：生成成功不等于发出去不丢格式，
      // 这里如实告知问题数量，让用户在推送前就知道该不该改。
      const violations = item.violations ?? []
      const errors = violations.filter((violation) => violation.level === 'error')
      const warns = violations.filter((violation) => violation.level === 'warn')
      if (errors.length) {
        showToast({
          type: 'error',
          message: `排版稿已生成，但有 ${errors.length} 个问题会导致公众号丢格式：${errors.map((violation) => violation.message).join('；')}`
        })
      } else if (warns.length) {
        showToast({
          type: 'warning',
          message: `排版稿已生成，另有 ${warns.length} 个提醒：${warns.map((violation) => violation.message).join('；')}`
        })
      } else {
        showToast({ type: 'success', message: `${platformNames[platform]}排版稿已生成` })
      }
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const saveAccountDefault = async (): Promise<void> => {
    if (!article?.accountId || platform === 'xiaohongshu') return
    setBusy(true)
    try {
      const saved = await window.moliu.layouts.setAccountDefault({ accountId: article.accountId, platform, themeId, styleConfig, customCss: customCss || undefined, expectedVersionId: accountLayout?.id ?? null })
      setAccountLayout(saved)
      setAccountLayoutVersions((versions) => [saved, ...versions.filter((version) => version.id !== saved.id)])
      showToast({ type: 'success', message: `已将「${selectedThemeName}」保存为${accountName ? `「${accountName}」` : '当前账号'}的${platformNames[platform]}版式 V${saved.versionNumber}，后续文章将自动套用` })
    } catch (error) {
      showToast({ type: 'error', message: `保存账号默认版式失败：${errorMessage(error)}` })
    } finally {
      setBusy(false)
    }
  }

  const exportLayoutPreset = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.moliu.app.exportLayoutPreset({ themeId, styleConfig, ...(customCss ? { customCss } : {}) })
      showToast(result.path
        ? { type: 'success', message: `版式包已导出：${result.path}` }
        : { type: 'info', message: '已取消导出版式包' })
    } catch (error) {
      showToast({ type: 'error', message: `导出版式包失败：${errorMessage(error)}` })
    } finally {
      setBusy(false)
    }
  }

  const importLayoutPreset = async (): Promise<void> => {
    setBusy(true)
    try {
      const bundle = await window.moliu.app.importLayoutPreset()
      if (!bundle) {
        showToast({ type: 'info', message: '已取消导入' })
        return
      }
      setThemeId(bundle.themeId)
      setStyleConfig(normalizeStyleConfig(bundle.styleConfig))
      setCustomCss(bundle.customCss ?? '')
      setSamplePreview(null)
      setShowingSamplePreview(true)
      showToast({ type: 'success', message: '版式包已载入编辑区；检查样稿后保存为账号新版式即可启用' })
    } catch (error) {
      showToast({ type: 'error', message: `导入版式包失败：${errorMessage(error)}` })
    } finally {
      setBusy(false)
    }
  }

  const copy = async (text: string, message: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      showToast({ type: 'success', message })
    } catch (error) {
      showToast({ type: 'error', message: `复制失败：${errorMessage(error)}` })
    }
  }

  /** 带格式复制：由主进程同时写入 HTML 与纯文本，粘贴到公众号编辑器才保留样式 */
  const copyRich = async (mode: 'wechat' | 'placeholders'): Promise<void> => {
    if (!selected || busy) return
    setBusy(true)
    try {
      const result = await window.moliu.clipboard.prepareLayout(selected.id, mode)
      showToast({
        type: 'success',
        message: mode === 'wechat' ? `已复制图文，已准备 ${result.imageCount} 张本地图片，请粘贴后核对` : `已复制正文与 ${result.imageCount} 个图片占位，请在公众号后台插入图片`,
        // 复制成功即就地给出"打开公众号后台"快捷出口（阶段五 6.1 动线收敛）
        action: mode === 'wechat'
          ? { label: '打开公众号后台', onClick: () => { void window.moliu.app.openExternal('https://mp.weixin.qq.com/').then(ok => { if (!ok) showToast({ type: 'error', message: '打开外部链接失败，请手动访问 mp.weixin.qq.com' }) }) } }
          : undefined
      })
    } catch (error) {
      showToast({ type: 'error', message: `复制失败：${errorMessage(error)}` })
    } finally { setBusy(false) }
  }

  /** 导出单文件 HTML（图片内嵌，离线可读）；path 为 null 表示用户在保存框取消 */
  const exportHtml = async (item: ArticleLayout): Promise<void> => {
    try {
      const result = await window.moliu.app.exportLayout({ layoutId: item.id })
      if (result.path) showToast({ type: 'success', message: `已导出单文件 HTML：${result.path}` })
      else showToast({ type: 'info', message: '已取消导出' })
    } catch (error) {
      showToast({ type: 'error', message: `导出失败：${errorMessage(error)}` })
    }
  }

  /** 导出长图 PNG（375px 宽、高度自适应）：小红书等图片流渠道的直接产物 */
  const exportLongImage = async (item: ArticleLayout): Promise<void> => {
    try {
      const result = await window.moliu.app.exportLayoutImage({ layoutId: item.id })
      if (result.path) showToast({ type: 'success', message: `长图已导出：${result.path}` })
      else showToast({ type: 'info', message: '已取消导出' })
    } catch (error) {
      showToast({ type: 'error', message: `长图导出失败：${errorMessage(error)}` })
    }
  }

  const remove = async (): Promise<void> => {
    if (!selected) return
    if (!(await confirm({ title: '删除排版稿？', message: '此操作不可撤销，关联的本地发布记录与复盘会一并删除（公众号后台草稿箱里的内容不受影响）。', danger: true, confirmLabel: '删除' }))) return
    try {
      await window.moliu.layouts.remove(selected.id)
      await refresh()
      showToast({ type: 'success', message: '排版稿已删除' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  return <div className="page layouts-page">
    <PageHeader
      title="文章排版"
      actions={articleId ? <><button className="button secondary" onClick={() => setImportOpen(true)}><FileUp size={16} />导入 HTML</button>{(selected?.platform === 'wechat' || (articleLayouts.length > 0 && platform === 'wechat')) && <button className="button primary" onClick={() => onNavigate('publishing', { articleId })}>去发布 <ArrowRight size={16} /></button>}</> : undefined}
    />
    {selectionError && <p className="inline-alert" role="alert">{selectionError}</p>}
    <SavedVersionGate article={article} onSaved={refresh} onNavigate={onNavigate} />

    {!articles.length ? (
      <EmptyState
        icon={FileText}
        title="还没有可排版的文章"
        description={NEED_ARTICLE_MESSAGE}
        actionLabel="去文章创作"
        onAction={() => onNavigate('articles')}
      />
    ) : (
      <div className="page-workspace layout-page-workspace">
        <div className="layout-setup">
        <h2 className="workspace-panel-title">排版设置</h2>
        <section className="layout-composer">
          <label className="field"><span>选择文章</span>
            <ArticlePicker value={articleId} onChange={selectArticle} />
          </label>
          <div className="field"><span className="field-label">发布平台</span>
            <Select ariaLabel="平台" value={platform} onChange={(value) => { setShowingSamplePreview(false); setPlatform(value as LayoutPlatform) }} options={selectablePlatforms.map((key) => ({ value: key, label: platformNames[key], hint: platformHints[key] }))} />
            <small className="micro-copy">
              {platform === 'web'
                ? '通用网页不走公众号推送，生成后可直接「导出单文件 HTML」。'
                : <>小红书图文与小绿书已统一至<button type="button" className="text-button" onClick={() => onNavigate('publishing', { ...(articleId ? { articleId } : {}), platform: 'xiaohongshu' })}>发布管理 → 小红书</button>。</>}
            </small>
          </div>
          <label className="field"><span>当前主题<em>{platform === 'xiaohongshu' ? '（纯文本不适用）' : ''}</em></span>
            <Select
              value={themeId}
              onChange={setThemeId}
              ariaLabel="排版主题"
              disabled={platform === 'xiaohongshu'}
              options={orderedThemes.map((theme) => ({
                value: theme.id,
                label: isRecentlyUsedTheme(recentThemeIds, theme.id) ? `${theme.name} · 最近使用` : theme.name,
                // 提示里带上适合的文章类型与视觉性格，省得"选了个色块但不知道合不合适"
                hint: `${theme.personality}（适合${theme.suitedFor.map((g) => genreLabels[g] ?? g).join('、')}）`
              }))}
            />
          </label>
          {platform === 'wechat' && article?.accountId && article.id === articleId && <section className="inline-content">
            <div className="inline-section-heading">公众号合集</div>
            <label className="field"><span>文章所属合集</span><Select ariaLabel="文章所属合集" value={collectionId} onChange={id => void selectCollection(id)} disabled={collectionBusy || accountLayoutLoading}
              options={[{ value: '', label: '不加入合集' }, ...collections.map(item => ({ value: item.id, label: item.name }))]} /></label>
            <label className="field"><span>合集名称</span><input value={collectionName} onChange={event => setCollectionName(event.target.value)} maxLength={80} disabled={collectionBusy} /></label>
            <label className="field"><span>合集模板</span><Select ariaLabel="合集模板" value={collectionTemplateId} onChange={setCollectionTemplateId} disabled={collectionBusy}
              options={[{ value: '', label: '继承账号默认版式' }, ...accountTemplates.map(item => ({ value: item.id, label: item.name }))]} /></label>
            <div className="layout-style-actions">
              <button className="button secondary compact" disabled={collectionBusy || !collectionName.trim()} onClick={() => void saveCollection(false)}>新建合集并加入</button>
              {collectionId && <button className="button ghost compact" disabled={collectionBusy || !collectionName.trim()} onClick={() => void saveCollection(true)}>更新合集</button>}
            </div>
          </section>}
          {platform === 'wechat' && accountTemplates.length > 0 && <label className="field"><span>本篇模板</span>
            <Select ariaLabel="本篇模板" value={chosenTemplate?.id ?? (usesAccountLayout ? 'account-default' : '')}
              disabled={busy || planBusy || accountLayoutLoading} placeholder="手动调整"
              onChange={useTemplate}
              options={[
                { value: 'account-default', label: accountLayout ? '账号默认版式' : '系统默认版式' },
                ...accountTemplates.map(template => ({ value: template.id, label: template.name }))
              ]} />
          </label>}
          <button
              className="button primary"
              disabled={busy || !articleId || needsSavedVersion || accountLayoutLoading || (platform === 'wechat' && annotationsStale)}
              onClick={() => void create()}
              title={!articleId ? '请先选择要排版的文章' : undefined}
            >
              <FileText size={16} />{busy ? '正在排版…' : '生成排版稿'}
          </button>
        </section>

        {platform !== 'xiaohongshu' && (
          <>
            <ThemeGallery themes={orderedThemes} value={themeId} onChange={setThemeId} disabled={accountLayoutLoading} />
            <button className="button secondary compact" disabled={accountLayoutLoading || samplePreviewLoading} onClick={() => {
              if (!showingSamplePreview) setSamplePreview(null)
              setShowingSamplePreview(!showingSamplePreview)
            }}>{samplePreviewLoading ? '正在更新样稿…' : showingSamplePreview ? '返回文章预览' : '预览完整组件样稿'}</button>
          </>
        )}

        {platform === 'wechat' && article && article.id === articleId && <section className="layout-advanced-options">
          <div className="inline-section-heading">逐段标注{articleAnnotations?.items.length ? ` · ${articleAnnotations.items.length} 段` : ''}</div>
          {annotationsStale ? <div role="status">
            <p>正文已有新版本。清除旧标注后，可按新正文重新选择。</p>
            <button type="button" className="button secondary compact" onClick={() => setAnnotationDraft(null)}>清除旧标注</button>
          </div> : <>
            <LayoutParagraphAnnotations key={`${article.currentVersionId}:${annotationEpoch}`}
              markdown={article.rawMarkdown} value={articleAnnotations?.items ?? []} disabled={busy || needsSavedVersion}
              onChange={(items: LayoutParagraphAnnotation[]) => setAnnotationDraft({ articleId, articleVersionId: article.currentVersionId, items })} />
            {annotationSuggestions?.articleVersionId === article.currentVersionId && <div className="layout-style-actions">
              <p>{annotationSuggestions.items.length} 条 AI 段落建议待确认</p>
              <ul>{annotationSuggestions.items.map(item => <li key={item.startLine}>
                {{ lead: '引言', key: '重点', ok: '结论' }[item.kind]} · {article.rawMarkdown.replace(/\r\n?/g, '\n').split('\n')[item.startLine]?.trim().slice(0, 100)}
              </li>)}</ul>
              <button type="button" className="button secondary compact" disabled={busy || needsSavedVersion} onClick={() => {
                const merged = new Map(annotationSuggestions.items.map(item => [item.startLine, item]))
                for (const item of articleAnnotations?.items ?? []) merged.set(item.startLine, item)
                setAnnotationDraft({ articleId, articleVersionId: article.currentVersionId, items: [...merged.values()].slice(0, 50) })
                setAnnotationSuggestions(undefined)
                setAnnotationEpoch(epoch => epoch + 1)
              }}>载入 AI 段落建议</button>
              <button type="button" className="button ghost compact" onClick={() => setAnnotationSuggestions(undefined)}>忽略建议</button>
            </div>}
            {selectedAnnotations?.items.length && selectedAnnotations.articleVersionId === article.currentVersionId ? (
              <button type="button" className="button ghost compact" disabled={busy || needsSavedVersion}
                onClick={() => {
                  setAnnotationDraft({ articleId, ...selectedAnnotations })
                  setAnnotationEpoch(epoch => epoch + 1)
                }}>载入所选排版稿标注</button>
            ) : null}
          </>}
        </section>}

        <section className="layout-advanced-options">
          <div className="inline-section-heading">高级排版设置</div>
          <div className="field"><span className="field-label">文章类型</span>
            <Select
              value={genre}
              onChange={(value) => {
                const next = value as ArticleGenre
                setGenre(next)
                // 一键预设：主题 + 样式差异项装配。叠加在当前值之上而非重置——
                // 否则会把账号版式已存的品牌首尾文案等用户配置一并清掉（走查实测踩中）
                const preset = genres.find((item) => item.id === next)?.preset
                if (preset) {
                  const matched = themes.find((theme) => theme.id === preset.themeId)
                  if (matched) setThemeId(matched.id)
                  setStyleConfig(current => normalizeStyleConfig({ ...current, ...preset.styleConfig }))
                }
              }}
              ariaLabel="文章类型"
              options={genres.map((item) => ({ value: item.id, label: item.label, hint: item.hint }))}
            />
            {genre && (() => {
              const preset = genres.find((item) => item.id === genre)?.preset
              return preset?.reason ? (
                <p className="micro-copy" title={`建议组件：${preset.components.join('、')}；主题与参数已按此装配，可继续微调。`}>推荐：{preset.reason}</p>
              ) : null
            })()}
          </div>
          {platform !== 'xiaohongshu' && (
            <section className="layout-plan-editor">
              <div className="inline-section-heading">AI 排版辅助（可选）<span>导读互动语 · 段落标注 · 补充插图</span></div>
              <p className="micro-copy">
                {articleHasImages
                  ? '正文已含配图（来自智能配图）；排版页专注版式与合规导出，此项仅用于补充导读/结尾语或段落标注。'
                  : '可选辅助：按正文结构建议导读、结尾互动语、推荐模板及未插入配图的落位。'}
              </p>
              <div className="layout-plan-toolbar">
                <Select
                  value={planModelTarget}
                  onChange={setPlanModelTarget}
                  ariaLabel="排版方案模型"
                  options={models.map(({ provider, model }) => ({ value: encodeModelTarget(provider.id, model.modelId), label: model.displayName, hint: provider.displayName }))}
                />
                <button className="button secondary" disabled={planBusy || !articleId || needsSavedVersion} onClick={() => void generatePlan()}>
                  <Sparkles size={16} />{planBusy ? '生成中…' : plan ? '重新生成方案' : '生成方案'}
                </button>
              </div>
              <label className="check-line"><input type="checkbox" checked={useLayoutSkill} onChange={(event) => setUseLayoutSkill(event.target.checked)} />启用排版多轮自检自修 Skill（渲染合规实测，发现告警自动修正）</label>
              {plan && planMeta && (
                <div className="layout-plan-card">
                  {!planMeta.extractionMatched && <p className="inline-alert">模型未按约定输出方案区块，以下为空方案；可直接排版（无轻编排），或换模型重试。</p>}
                  {planMeta.warnings.length > 0 && (
                    <ul className="layout-plan-warnings">
                      {planMeta.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                    </ul>
                  )}
                  <label className="layout-plan-apply">
                    <input type="checkbox" checked={planEnabled} onChange={(event) => setPlanEnabled(event.target.checked)} />
                    生成排版稿时应用本方案（取消则按纯文字排版）
                  </label>
                  {plan.insertions.length > 0 ? plan.insertions.map((insertion, index) => (
                    <div className="layout-plan-insertion" key={`${insertion.assetFileName}-${index}`}>
                      <img src={`moliu-asset://assets/${insertion.assetFileName}`} alt={insertion.alt} />
                      <div className="layout-plan-insertion-main">
                        <div className="layout-plan-anchor-row">
                          <Select
                            value={insertion.anchor}
                            onChange={(value) => setPlan((current) => current ? { ...current, insertions: current.insertions.map((item, itemIndex) => itemIndex === index ? { ...item, anchor: value as typeof item.anchor } : item) } : current)}
                            ariaLabel="插入位置"
                            options={[
                              { value: 'leading', label: '文首' },
                              { value: 'after-paragraph', label: '指定段落之后' },
                              { value: 'before-ending', label: '结尾之前' }
                            ]}
                          />
                          {insertion.anchor === 'after-paragraph' && (
                            <NumberInput
                              min={1}
                              max={planMeta.paragraphCount}
                              value={insertion.paragraph ?? 1}
                              aria-label="段落序号"
                              onChange={(event) => {
                                const next = Math.min(Math.max(Number(event.target.value) || 1, 1), planMeta.paragraphCount)
                                setPlan((current) => current ? { ...current, insertions: current.insertions.map((item, itemIndex) => itemIndex === index ? { ...item, paragraph: next } : item) } : current)
                              }}
                            />
                          )}
                        </div>
                        <small>{insertion.note || insertion.alt || insertion.assetFileName}</small>
                      </div>
                      <button className="button ghost compact" title="移除该插入点" onClick={() => setPlan((current) => current ? { ...current, insertions: current.insertions.filter((_, itemIndex) => itemIndex !== index) } : current)}>
                        <X size={14} />
                      </button>
                    </div>
                  )) : <p className="micro-copy">{planMeta.extractionMatched ? '方案没有配图插入点（可能本篇没有可用图片资产）。' : '无插入点。'}</p>}
                  {(plan.recommendedThemeId || plan.recommendedReason) && (
                    <p className="layout-plan-theme">
                      {plan.recommendedThemeId
                        ? <>AI 推荐「{themes.find((theme) => theme.id === plan.recommendedThemeId)?.name ?? plan.recommendedThemeId}」并已选用{plan.recommendedReason ? `：${plan.recommendedReason}` : ''}</>
                        : <>模板建议：{plan.recommendedReason}</>}
                    </p>
                  )}
                  {plan.coverAssetFileName && articleId && (
                    <div className="layout-plan-insertion">
                      <img src={`moliu-asset://assets/${plan.coverAssetFileName}`} alt="推荐封面" />
                      <div className="layout-plan-insertion-main">
                        <strong>AI 推荐封面位</strong>
                        <small>{plan.coverAssetFileName}</small>
                      </div>
                      <button
                        type="button"
                        className="button secondary compact"
                        disabled={busy}
                        onClick={() => void (async () => {
                          try {
                            const packs = await window.moliu.visuals.list(articleId)
                            const assets = (await Promise.all(packs.map(pack => window.moliu.visuals.listAssets(pack.id)))).flat()
                            const matched = assets.find(asset => asset.fileName === plan.coverAssetFileName)
                            if (!matched) { showToast({ type: 'warning', message: '未找到对应的封面资产，请到发布页手动选择' }); return }
                            const [existing, channel] = await Promise.all([
                              window.moliu.publishing.getForm(articleId).catch(() => null),
                              window.moliu.publishing.getWechatChannel().catch(() => null)
                            ])
                            await window.moliu.publishing.saveForm({
                              articleId,
                              appId: existing?.appId || channel?.appId || '',
                              layoutId: existing?.layoutId ?? selected?.id ?? '',
                              publishTitle: existing?.publishTitle,
                              author: existing?.author ?? '',
                              digest: existing?.digest ?? '',
                              coverAssetId: matched.id,
                              thumbMediaId: '',
                              contentSourceUrl: existing?.contentSourceUrl ?? ''
                            })
                            showToast({ type: 'success', message: '已将推荐封面同步到发布页' })
                          } catch (error) {
                            showToast({ type: 'error', message: errorMessage(error) })
                          }
                        })()}
                      >
                        设为封面
                      </button>
                    </div>
                  )}
                  <label className="field"><span>导读<em>文首引用块</em></span>
                    <textarea rows={2} maxLength={300} value={plan.leadIn ?? ''} placeholder="留空则不加导读" onChange={(event) => setPlan((current) => current ? { ...current, leadIn: event.target.value || undefined } : current)} />
                  </label>
                  <label className="field"><span>结尾互动语<em>文末段落</em></span>
                    <textarea rows={2} maxLength={300} value={plan.closing ?? ''} placeholder="留空则不加互动语" onChange={(event) => setPlan((current) => current ? { ...current, closing: event.target.value || undefined } : current)} />
                  </label>
                  {planMeta?.skillTrace && planMeta.skillTrace.length > 0 && (
                    <section className="editorial-input-summary">
                      <div className="inline-section-heading">排版自检自修轨迹（{planMeta.skillTrace.length} 步）</div>
                      {planMeta.skillTrace.map((step, index) => <p key={index}><strong>{step.phase}</strong>：{step.summary}</p>)}
                    </section>
                  )}
                </div>
              )}
            </section>
          )}
          {platform !== 'xiaohongshu' && (
            <section className="layout-style-editor">
              <div className="inline-section-heading">固定版式设计<span>正文、标题、引用、图片、品牌首尾组件</span></div>
              <LayoutStyleFields value={styleConfig} onChange={setStyleConfig} disabled={accountLayoutLoading || busy} platform={platform} themes={themes} themeId={themeId} brandSourceHint={accountLayout ? `固定首尾文案已带入${accountName ? `「${accountName}」` : '账号'}版式 V${accountLayout.versionNumber}，可按篇修改` : undefined} />
              <div className="layout-style-toolbar">
                <p className="micro-copy">{article?.accountId && accountLayout ? `当前默认：${themes.find((theme) => theme.id === accountLayout.themeId)?.name ?? accountLayout.themeId} · V${accountLayout.versionNumber}` : ''}</p>
                <div className="layout-style-actions">
                  <button className="button ghost compact" disabled={busy || accountLayoutLoading} onClick={() => void importLayoutPreset()}>导入版式包</button>
                  <button className="button ghost compact" disabled={busy || accountLayoutLoading} title={customCss ? '自定义 CSS 会随版式包一并导出' : undefined} onClick={() => void exportLayoutPreset()}>导出当前参数</button>
                  {article?.accountId && <button className="button ghost compact" disabled={busy || accountLayoutLoading || (accountLayout?.themeId === themeId && (accountLayout.customCss ?? '') === customCss && sameStyleConfig(accountLayout.styleConfig, styleConfig))} onClick={() => void saveAccountDefault()} title={`设为${accountName ?? '此账号'}的${platformNames[platform]}默认版式`}>
                    <Save size={14} />{accountLayout ? '将当前设置设为新版式' : `设为默认版式`}
                  </button>}
                </div>
              </div>
            </section>
          )}
          {article?.accountId && accountLayoutVersions.length > 0 && platform !== 'xiaohongshu' && (
            <section className="layout-style-history">
              <div className="inline-section-heading">账号版式历史<span>{accountLayoutVersions.length} 个版本</span></div>
              <div className="layout-style-history-list">
                {accountLayoutVersions.map((version) => (
                  <div className="layout-style-history-row" key={version.id}>
                    <span><strong>V{version.versionNumber} · {themes.find((theme) => theme.id === version.themeId)?.name ?? version.themeId}</strong><small>{formatDate(version.createdAt)}{version.id === accountLayout?.id ? ' · 当前启用' : ''}</small></span>
                    {version.id !== accountLayout?.id && <button className="button ghost compact" disabled={accountLayoutLoading || busy} onClick={() => { setThemeId(version.themeId); setStyleConfig(normalizeStyleConfig(version.styleConfig)); setCustomCss(version.customCss ?? '') }}>载入参数</button>}
                  </div>
                ))}
              </div>
            </section>
          )}
        </section>

        </div>

        <section className="layout-workbench">
          <aside className="layout-versions">
            <header><h2 className="workspace-panel-title">排版稿</h2><span aria-label="排版稿数量">{articleLayouts.length}</span></header>
            {articleLayouts.length ? articleLayouts.map((item, index) => (
              <button key={item.id} title={`${item.title} · ${formatDate(item.createdAt)}`} aria-label={`第 ${index + 1} 份 · ${item.title} · ${platformNames[item.platform]} · ${formatDate(item.createdAt)}`} aria-pressed={item.id === effectiveSelectedId} className={`layout-version-item ${item.id === effectiveSelectedId ? 'active' : ''}`} onClick={() => { setSelectedId(item.id); setShowLivePreview(false) }}>
                <strong>{platformNames[item.platform]}{item.themeId && item.themeId !== 'custom' ? ` · ${themes.find((theme) => theme.id === item.themeId)?.name ?? item.themeId}` : ''}{item.layoutVersionId ? ' · 账号版式快照' : ''}</strong>
                <SourceBadge source={item.importSource} />
                {articleLayouts.filter(layout => layout.platform === item.platform && layout.themeId === item.themeId).length > 1 && <span className="layout-version-title">{index + 1}. {item.title}</span>}
                <small>{formatDate(item.createdAt)}</small>
              </button>
            )) : null}
          </aside>
          <section className="layout-preview-pane" aria-label="排版预览">
            {showingSamplePreview ? samplePreview ? (
              <div className="layout-preview layout-sample-preview">
                <header className="layout-preview-head">
                  <div>
                    <span className="badge success">{themes.find(theme => theme.id === samplePreview.themeId)?.name ?? selectedThemeName} · 校准样稿</span>
                    <h3>{samplePreview.title}</h3>
                    <Select ariaLabel="兼容样稿" value={sampleChoice} onChange={setSampleChoice} options={[{ value: 'standard', label: '标准组件样稿' }, ...WECHAT_LAYOUT_SAMPLE_OPTIONS]} />
                  </div>
                  <button className="button ghost compact" onClick={() => setShowingSamplePreview(false)}>返回文章</button>
                </header>
                <div className="layout-device-wrap">
                  {darkAccent && <p className="inline-alert" role="status">强调色 {darkAccent.from} 在微信暗色模式下对比度不足（≈{darkAccent.original.toFixed(1)}:1），预览已自动换用更亮的 {darkAccent.to}（≈{darkAccent.contrast.toFixed(1)}:1）；正式排版稿保持原色，微信端按自己的算法转换。</p>}
                  <p className="layout-device-hint micro-copy"><Smartphone size={13} />样稿会随当前参数自动更新；品牌首尾文字也会同步展示
                    <button type="button" className="text-button" onClick={() => setDarkPreview(value => !value)}>
                      <Moon size={13} />{darkPreview ? '切回浅色' : '预览暗色'}
                    </button>
                  </p>
                  <div className={`layout-device${darkPreview ? ' layout-device-dark' : ''}`}>
                    <FlowPreviewFrame className="layout-preview-frame" title="固定版式组件样稿预览" srcDoc={layoutPreviewDocument(samplePreview.html, { dark: darkPreview, accentOverride: darkAccent ? { from: darkAccent.from, to: darkAccent.to } : undefined })} />
                  </div>
                </div>
              </div>
            ) : (
              <EmptyState icon={FileText} title="正在生成版式样稿" description="样稿预览不会保存成正式排版稿。" />
            ) : showLivePreview && articleId && platform === 'wechat' ? (
              <div className="layout-preview">
                <header className="layout-preview-head"><h3>实时预览</h3>
                  {selected && <button className="button ghost compact" onClick={() => setShowLivePreview(false)}>查看已保存排版稿</button>}
                </header>
                {annotationsStale ? <p role="status">正文已有新版本，请重新确认段落标注。</p>
                  : livePreviewError ? <p role="alert">{livePreviewError}</p>
                  : livePreview ? <div className="layout-device-wrap"><div className="layout-device">
                    <FlowPreviewFrame className="layout-preview-frame" title="公众号实时预览" srcDoc={layoutPreviewDocument(livePreview.html)} />
                    </div></div> : <p role="status">正在更新预览…</p>}
              </div>
            ) : selected ? (
              <div className="layout-preview">
                {platform === 'wechat' && <button className="button ghost compact" onClick={() => setShowLivePreview(true)}>查看实时预览</button>}
                <section className="layout-preview-info"><div className="inline-section-heading">排版稿信息 · {selected.title}</div><header className="layout-preview-head">
                  <div>
                    <span className={`badge ${selected.platform === 'wechat' ? 'success' : 'neutral'}`}>{platformNames[selected.platform]}</span>
                    <h3>{selected.title}</h3>
                    <p>来自《{articles.find((item) => item.id === selected.articleId)?.title ?? '文章'}》 · {selected.articleStatusSnapshot === 'draft' ? '草稿版本' : '已锁定版本'} · {formatDate(selected.createdAt)}</p>
                    <div className="layout-counters">
                      <span className={`badge ${titleLimits[selected.platform] && selected.title.length > titleLimits[selected.platform] ? 'danger' : 'neutral'}`}>
                        标题 {selected.title.length}{titleLimits[selected.platform] ? `/${titleLimits[selected.platform]}` : ''} 字
                      </span>
                      <span className="badge neutral">正文 {selected.plainText.length} 字</span>
                    </div>
                  </div>
                  <button className="icon-button danger" title="删除排版稿" aria-label="删除排版稿" onClick={() => void remove()}><Trash2 size={16} /></button>
                </header></section>
                {titleLimits[selected.platform] && selected.title.length > titleLimits[selected.platform] && <p className="inline-alert" role="status">标题 {selected.title.length} 字，超过{platformNames[selected.platform]}的 {titleLimits[selected.platform]} 字上限。</p>}
                {article && selected.articleVersionId !== article.currentVersionId && <p className="inline-alert" role="status">此排版稿基于较早正文；当前正文已更新至第 {article.versionCount} 版。可继续查看旧稿，或<button className="text-button" disabled={busy} onClick={() => void create()}>基于最新正文重新排版</button>。</p>}
                <div className="layout-actions">
                  <button className="button secondary compact" onClick={() => void copy(selected.plainText, '已复制纯文本正文')} title="复制不含样式的纯文本，适合小红书等纯文本编辑器"><Copy size={16} />复制纯文本</button>
                  <button className="button secondary compact" onClick={() => void copy(selected.html, 'HTML 源码已复制')} title="复制 HTML 源码，供网页或支持源码的编辑器使用"><Code2 size={16} />复制 HTML 源码</button>
                  <button className="button secondary compact" onClick={() => void exportLongImage(selected)} title="导出 375px 宽长图 PNG，适合小红书等图片流渠道"><ImageDown size={16} />导出长图</button>
                    <div className="inline-action-group">
                      {selected.platform !== 'xiaohongshu' && <><button className="button ghost compact" disabled={busy} onClick={() => void copyRich('wechat')}><Copy size={16} />复制图文（带格式）</button><button className="button ghost compact" disabled={busy} onClick={() => void copyRich('placeholders')}>复制正文，手动插图</button></>}
                      <button className="button ghost compact" onClick={() => void exportHtml(selected)} title="导出图片内嵌的单文件 HTML，离线可打开"><FileDown size={16} />导出 HTML 文件</button>
                    </div>
                </div>
                {selected.platform === 'wechat' && <WechatCompatibilityReport key={selected.id} layout={selected} />}
                {selected.platform === 'wechat' ? (
                  <div className="layout-device-wrap">
                    <p className="layout-device-hint micro-copy">
                      <Smartphone size={16} />按手机宽度（375px）预览，与实际发布使用同一套排版结果
                      <button type="button" className="text-button" onClick={() => setDarkPreview(value => !value)}>
                        <Moon size={13} />{darkPreview ? '切回浅色' : '预览暗色'}
                      </button>
                    </p>
                    <div className={`layout-device${darkPreview ? ' layout-device-dark' : ''}`}>
                      <FlowPreviewFrame className="layout-preview-frame" title="公众号排版预览" srcDoc={layoutPreviewDocument(selected.html, { dark: darkPreview, accentOverride: darkAccent ? { from: darkAccent.from, to: darkAccent.to } : undefined })} />
                    </div>
                  </div>
                ) : selected.platform === 'xiaohongshu' ? (
                  <div className="layout-device-wrap">
                    <p className="layout-device-hint micro-copy"><Smartphone size={16} />小红书为纯文本，复制后在 App 内粘贴使用</p>
                    <div className="layout-device">
                      <pre className="layout-plain-text">{selected.plainText}</pre>
                    </div>
                  </div>
                ) : (
                  <FlowPreviewFrame className="layout-preview-frame layout-preview-frame-web" title="网页排版预览" srcDoc={layoutPreviewDocument(selected.html)} />
                )}
              </div>
            ) : (
              <EmptyState icon={FileText} title={articleLayouts.length ? "选择排版稿查看预览" : "生成排版稿后可在这里预览"} />
            )}
          </section>
        </section>
      </div>
    )}
    {ConfirmPortal}
    <ImportDialog
      open={importOpen}
      kind="layout"
      associations={{ articleId }}
      onClose={() => setImportOpen(false)}
      onImported={(result) => { void refresh().then(() => { if (result.created[0]) setSelectedId(result.created[0].id) }) }}
      showToast={showToast}
    />
  </div>
}
