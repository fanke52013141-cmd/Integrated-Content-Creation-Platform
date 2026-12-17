import { describe, expect, it, onTestFinished } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ArticleLayoutService, renderLayoutMarkdown } from '../src/main/services/article-layout-service.js'
import { replaceArticleHeadline, TitleDigestService } from '../src/main/services/title-digest-service.js'
import { createAccountFields } from '../src/shared/domain.js'
import { planAutomaticPreview, previewHeadlines, previewRequest, snapshotPresentation } from '../src/shared/preview-layout.js'
import { resolvePublishLayout } from '../src/shared/publish-layout.js'
import { currentDigest, digestNeedsReview } from '../src/shared/publish-digest.js'

let db: AppDatabase
const goose = { themeId: 'goose-paper', styleConfig: {}, customCss: '' }
const body = '# 原标题\n\n## 为什么会这样\n\n测试数据为 17 条，其中 3 条不符合条件。\n\n> 核对后再给结论。'
function setup(withAccount = false) {
  db = new AppDatabase(':memory:')
  onTestFinished(() => db.close())
  const accountId = withAccount ? db.saveAccount({ fields: createAccountFields({ 账号名称: '验证号' }), wizardAnswers: [], status: 'draft', source: 'manual' }).id : undefined
  const article = db.saveArticle({ accountId, materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: body })
  return { article, service: new ArticleLayoutService(db) }
}

describe('写作直达手机预览', () => {
  it('无账号、无模型、未评审的新稿初次排版，第二次只复用原快照', () => {
    const { article, service } = setup()
    const plan = planAutomaticPreview(article, [])
    const created = service.create(plan.request!)
    expect(created).toMatchObject({ articleId: article.id, articleVersionId: article.currentVersionId, platform: 'wechat', themeId: 'editorial' })
    expect(created.plainText).toContain('17 条')
    expect(planAutomaticPreview(article, db.listArticleLayouts()).layout?.id).toBe(created.id)
    expect(db.listArticleLayouts()).toHaveLength(1)
    expect(db.getArticle(article.id)?.rawMarkdown).toBe(body)
  })

  it('有合集模板时优先于账号默认，复用样式时不把账号 CSS 泄漏给所选模板', () => {
    const { article, service } = setup(true)
    const binding = db.setAccountLayoutDefault({ accountId: article.accountId!, platform: 'wechat', themeId: 'modern', customCss: 'p { color: #be123c; }' })
    const inherited = service.create(planAutomaticPreview(article, []).request!)
    expect(inherited.layoutVersionId).toBe(binding.id)
    const special = service.create(planAutomaticPreview(article, [], undefined, goose).request!)
    expect(special.themeId).toBe('goose-paper')
    expect(special.layoutConfigSnapshot?.customCss).toBeUndefined()
    expect(planAutomaticPreview(article, [special, inherited], inherited.id).layout?.id).toBe(inherited.id)
    expect(planAutomaticPreview(article, [special, inherited], 'deleted').layout?.id).toBe(special.id)
  })

  it('显式历史入口永远不自动替换；新正文只复用主题，不搬运旧段落建议', () => {
    const { article, service } = setup()
    const prior = service.create(previewRequest(article, goose, {
      insertions: [], annotations: { articleVersionId: article.currentVersionId, items: [{ kind: 'key', startLine: 4 }] }
    }))
    const next = db.saveArticle({ ...article, source: 'manual', rawMarkdown: body + '\n\n新增结论。' })
    const request = planAutomaticPreview(next, [prior]).request!
    expect(request.themeId).toBe('goose-paper')
    expect(request.plan).toBeUndefined()
    const current = service.create(request)
    expect(resolvePublishLayout([prior, current], { articleId: article.id, layoutId: prior.id }).layout?.id).toBe(prior.id)
    expect(resolvePublishLayout([current], { layoutId: prior.id }).error).toContain('不存在')
    expect(planAutomaticPreview(next, [prior, current], prior.id).layout?.id).toBe(current.id)
    expect(() => previewRequest(next, goose, prior.layoutConfigSnapshot?.plan)).toThrow('旧版本')
  })

  it('换模板复用同一版已确认的语义标注，不引入账号 CSS、不新建正文', () => {
    const { article, service } = setup()
    const plan = { insertions: [], annotations: { articleVersionId: article.currentVersionId, items: [{ kind: 'ok' as const, startLine: 4 }] } }
    const layout = service.create(previewRequest(article, goose, plan))
    const next = service.create(previewRequest(article, { ...snapshotPresentation(layout), themeId: 'modern' }, layout.layoutConfigSnapshot?.plan))
    expect(next.layoutConfigSnapshot?.plan).toEqual(plan)
    expect(db.getArticle(article.id)?.versionCount).toBe(1)
  })

  it('不串其它文章或平台，正文变更/暂存后阻止旧预览创建', () => {
    const { article, service } = setup()
    const other = db.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 另一篇\n\n不相关' })
    const layouts = [service.create(previewRequest(other, goose)), service.create({ articleId: article.id, platform: 'web' })]
    const plan = planAutomaticPreview(article, layouts)
    expect(plan.layout).toBeUndefined()
    db.workflow.saveDraft({ articleId: article.id, baseVersionId: article.currentVersionId, content: '暂存' })
    expect(() => service.create(plan.request!)).toThrow()
    db.workflow.discardDraft(article.id)
    db.saveArticle({ ...article, source: 'manual', rawMarkdown: '# 已改变' })
    expect(() => service.create(plan.request!)).toThrow('新版本')
  })
})

describe('发布标题与正文标题分开', () => {
  it('只改最外层首个一级标题，不碰代码注释、引用、后续正文，标题中的标点按原文字面呈现', () => {
    const prefix = ['~~~sh', '# 脚本注释', '~~~', '', '> # 引用中的标题', ''].join('\n') + '\n'
    const suffix = '\n\n# 其他段落\n\n保留内容'
    const title = 'AI 试验 $& **标记**'
    const raw = replaceArticleHeadline(prefix + '旧标题\n====' + suffix, title)
    expect(raw.startsWith(prefix)).toBe(true)
    expect(raw.endsWith(suffix)).toBe(true)
    expect(renderLayoutMarkdown(raw, 'wechat').title).toBe(title)
    expect(() => replaceArticleHeadline(raw, '标题\n改写其他段落')).toThrow('单行')
  })

  it('同名标题合并预览，不同标题分别显示；关闭正文标题只新建排版稿，不改正文、旧稿和模板', () => {
    const { article, service } = setup()
    const style = { ...goose, styleConfig: { showTitleInBody: true, brandHeaderText: '心流' } }
    const withTitle = service.create(previewRequest(article, style))
    expect(previewHeadlines(withTitle, '')).toBe('same')
    expect(previewHeadlines(withTitle, '原标题')).toBe('same')
    expect(previewHeadlines(withTitle, '发布用标题')).toBe('different')
    const presentation = snapshotPresentation(withTitle)
    const reduced = service.create(previewRequest(article, {
      ...presentation, styleConfig: { ...presentation.styleConfig, showTitleInBody: false }
    }))
    expect(previewHeadlines(reduced, '原标题')).toBe('external-only')
    expect(reduced.html).not.toContain('<h1')
    expect(reduced.html).toContain('心流')
    expect(withTitle.html).toContain('<h1')
    expect(style.styleConfig.showTitleInBody).toBe(true)
    expect(db.getArticle(article.id)).toMatchObject({ versionCount: 1, rawMarkdown: body })
    expect(db.listArticleLayouts()).toHaveLength(2)
  })

  it('手动采用发布标题不修改正文；明确同步后保存同篇 V2，保留旧版本、封面与人工摘要', () => {
    const { article, service } = setup()
    const old = service.create(previewRequest(article, goose))
    const original = { articleId: article.id, layoutId: old.id, appId: '', coverAssetId: 'cover', thumbMediaId: '', author: '作者', digest: '人工摘要',
      digestSource: 'manual' as const, digestVersionId: article.currentVersionId, publishTitle: '#最终标题', publishTitleVersionId: article.currentVersionId, contentSourceUrl: '' }
    db.workflow.saveForm(original)
    expect(db.getArticle(article.id)?.versionCount).toBe(1)
    const workshop = new TitleDigestService(db, {} as never, {} as never)
    const saved = workshop.applyTitleAndDigest({ articleId: article.id, expectedVersionId: article.currentVersionId, title: original.publishTitle }, true).article
    const form = db.workflow.getForm(article.id)!
    expect(saved.id).toBe(article.id)
    expect(saved.versionCount).toBe(2)
    expect(saved.versions.find(v => v.id === article.currentVersionId)?.rawMarkdown).toBe(body)
    expect(form).toMatchObject({ publishTitleVersionId: saved.currentVersionId, coverAssetId: 'cover', digest: '人工摘要' })
    expect(digestNeedsReview(saved, currentDigest(saved, form))).toBe(true)
    const next = service.create(planAutomaticPreview(saved, db.listArticleLayouts()).request!)
    expect(next.themeId).toBe('goose-paper')
    expect(next.title).toBe('#最终标题')
    expect(old.title).toBe('原标题')
  })
})
