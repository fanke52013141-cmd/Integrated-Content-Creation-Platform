import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { registerPublishingIpc } from '../src/main/ipc-publishing.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import { ArticleLayoutService } from '../src/main/services/article-layout-service.js'
import { WechatPublishService } from '../src/main/services/wechat-publish-service.js'
import type { Publication, PublishFormDraft, PushWechatDraftInput } from '../src/shared/contracts.js'

const databases: AppDatabase[] = []
const immediate = { attempts: 1, pollIntervalMs: 0 }
const keys = { readWechatPublishSecret: () => 'mock-secret' } as unknown as KeyStore

afterEach(() => {
  vi.unstubAllGlobals()
  for (const db of databases.splice(0)) db.close()
})

function setup() {
  const db = new AppDatabase(':memory:')
  databases.push(db)
  const appId = 'wx-a'
  db.saveWechatPublishChannel({ appId, enabled: true }, Buffer.from('mock'))
  const article = db.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 原标题\n\n正文 V1', source: 'manual' })
  const layout = new ArticleLayoutService(db).create({ articleId: article.id, platform: 'wechat' })
  const form: PublishFormDraft = {
    articleId: article.id, layoutId: layout.id, appId, publishTitle: '交付标题', publishTitleVersionId: article.currentVersionId,
    digest: '发布摘要', digestSource: 'manual', digestVersionId: article.currentVersionId, author: '测试作者',
    contentSourceUrl: '', coverAssetId: '', thumbMediaId: 'cover-a'
  }
  const expected = { ...form, coverAssetId: undefined, contentSourceUrl: undefined }
  db.workflow.saveForm(form)
  const createPublisher = () => new WechatPublishService(db, keys, { readAssetFile: async () => Buffer.from('image') } as never, 'https://wechat.invalid')
  const service = createPublisher()
  const changeBody = () => db.saveArticle({ ...article, rawMarkdown: '# 改后标题\n\n正文 V2', source: 'manual' })
  const confirm = (record: Publication, preview: PushWechatDraftInput = expected) =>
    service.freepublish({ publicationId: record.id, expected: preview }, immediate)

  // 所有请求均在本地截断，按 endpoint 记账，断言真正发生的写请求数量。
  const calls: string[] = []
  const responses: Record<string, () => unknown> = {
    token: () => ({ access_token: 'token' }),
    'draft/add': () => ({ media_id: 'remote-' + calls.length }),
    'freepublish/submit': () => ({ publish_id: 'task-1' }),
    'freepublish/get': () => ({ publish_status: 0, article_id: 'done' }),
    'material/add_material': () => ({ media_id: 'uploaded-cover' })
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const key = new URL(url).pathname.slice('/cgi-bin/'.length)
    calls.push(key)
    return Response.json(await responses[key]!())
  }))
  return { db, service, article, layout, form, expected, changeBody, confirm, createPublisher, responses, calls }
}

describe('公众号交付双重校验', () => {
  it('V1 已入箱，V2 保存后不能发表 V1，旧草稿及快照保留', async () => {
    const { service, db, expected, changeBody, confirm, calls } = setup()
    const old = await service.pushDraft(expected)
    expect(old.status).toBe('draft')
    changeBody()
    calls.length = 0
    await expect(confirm(old)).rejects.toThrow('正文已有新版本')
    await expect(service.pushDraft(expected)).rejects.toThrow('正文已有新版本')
    expect(calls).toEqual([])
    expect(db.getPublication(old.id)).toEqual(old)
  })

  it.each([
    ['目标公众号', { appId: 'wx-b' }],
    ['发布标题', { publishTitle: '另一个标题' }],
    ['摘要', { digest: '新摘要' }],
    ['封面', { thumbMediaId: 'cover-b' }],
    ['封面', { coverAssetId: 'other-asset' }],
    ['作者', { author: '另一位作者' }],
    ['原文链接', { contentSourceUrl: 'https://example.org/article' }],
    ['排版稿', { layoutId: 'another-layout' }],
    ['发布标题', { publishTitleVersionId: 'outdated' }],
    ['摘要', { digestVersionId: 'outdated' }]
  ] as const)('仅修改 %s：旧的表单、旧的前端确认或并发保存均不能绕过', async (reason, change) => {
    const { db, service, form, expected, confirm, calls } = setup()
    const old = await service.pushDraft(expected)
    calls.length = 0
    await expect(confirm(old, { ...expected, ...change })).rejects.toThrow(reason)
    db.workflow.saveForm({ ...form, ...change })
    await expect(confirm(old)).rejects.toThrow(reason)
    await expect(service.pushDraft(expected)).rejects.toThrow(reason)
    expect(calls).toEqual([])
    expect(db.listPublications()).toEqual([old])
  })

  it('多版本旧表单的手写标题未记录版本时先要求复核，不静默沿用', async () => {
    const { service, form, db, changeBody, calls } = setup()
    const next = changeBody()
    const layout = new ArticleLayoutService(db).create({ articleId: next.id, platform: 'wechat' })
    const legacy = { ...form, layoutId: layout.id, digestVersionId: next.currentVersionId, publishTitleVersionId: undefined }
    db.workflow.saveForm(legacy)
    await expect(service.pushDraft(legacy)).rejects.toThrow('核对标题')
    expect(calls).toEqual([])
    const checked = { ...legacy, publishTitleVersionId: next.currentVersionId }
    db.workflow.saveForm(checked)
    await expect(service.pushDraft(checked)).resolves.toMatchObject({ status: 'draft' })
  })

  it('更换公众号、正文有尚未保存的草稿时，阻止已入箱文章发表', async () => {
    const { db, service, expected, article, confirm, calls } = setup()
    const record = await service.pushDraft(expected)
    calls.length = 0
    db.saveWechatPublishChannel({ appId: 'wx-b', enabled: true }, Buffer.from('new'))
    await expect(confirm(record)).rejects.toThrow('目标公众号已变化')
    db.saveWechatPublishChannel({ appId: 'wx-a', enabled: true }, Buffer.from('mock'))
    db.workflow.saveDraft({ articleId: article.id, baseVersionId: article.currentVersionId, content: '未保存' })
    await expect(confirm(record)).rejects.toThrow('暂存修改')
    expect(calls).toEqual([])
  })

  it('已有其他模板不自动作废当前布局；明确切换后只允许新布局的草稿发表', async () => {
    const { db, service, expected, form, article, confirm, calls } = setup()
    const nextLayout = new ArticleLayoutService(db).create({ articleId: article.id, platform: 'wechat', themeId: 'tech-blue' })
    const previous = await service.pushDraft(expected)
    const next = { ...expected, layoutId: nextLayout.id }
    db.workflow.saveForm({ ...form, layoutId: next.layoutId })
    const current = await service.pushDraft(next)
    await expect(confirm(previous)).rejects.toThrow('排版稿')
    await expect(confirm(current, next)).resolves.toMatchObject({ status: 'published' })
    await expect(confirm(current, next)).rejects.toThrow('已发表成功')
    expect(calls.filter(path => path === 'freepublish/submit')).toHaveLength(1)
  })

  it('按公众号和实际封面素材核对；缓存的手填 media_id 不覆盖已选的本地封面', async () => {
    const { db, service, article, form, expected, confirm, calls } = setup()
    const pack = db.saveVisualPack({ articleId: article.id, articleVersionId: article.currentVersionId, articleStatusSnapshot: article.status, providerId: 'test', model: 'test', cover: { prompt: '封面', visual: '图片', overlayText: '' }, inlineImages: [], releaseImages: [], rawXml: '' })
    const cover = db.saveVisualAsset({ packId: pack.id, kind: 'cover', slot: 0, prompt: '封面', fileName: 'cover.png', source: 'imported' })
    const preview = { ...expected, coverAssetId: cover.id, thumbMediaId: undefined }
    db.workflow.saveForm({ ...form, coverAssetId: cover.id })
    const old = await service.pushDraft(preview)
    expect(old.thumbMediaId).toBe('uploaded-cover')
    db.workflow.saveUpload(cover.id, form.appId, 'cover', 'changed')
    await expect(confirm(old, preview)).rejects.toThrow('草稿封面')
    expect(calls).not.toContain('freepublish/submit')
    db.workflow.saveUpload(cover.id, form.appId, 'cover', old.thumbMediaId)
    await expect(confirm(old, preview)).resolves.toMatchObject({ status: 'published' })
  })

  it('旧交付未存快照或保存的 HTML 不匹配：历史可查、可登记既往链接，不能提交', async () => {
    const { db, article, layout, expected, confirm, calls } = setup()
    const history = { articleId: article.id, articleVersionId: article.currentVersionId, layoutId: layout.id, channelId: 'wechat-official' as const,
      title: expected.publishTitle!, status: 'draft' as const, externalDraftId: 'old', thumbMediaId: expected.thumbMediaId }
    const old = db.createPublication(history)
    const inconsistent = db.createPublication({ ...history, snapshot: { appId: expected.appId, html: '<p>其他内容</p>', input: expected } })
    await expect(confirm(old)).rejects.toThrow('快照')
    await expect(confirm(inconsistent)).rejects.toThrow('排版稿')
    expect(db.listPublications()).toHaveLength(2)
    expect(db.markPublicationPublished(old.id, 'https://mp.weixin.qq.com/s/mock').status).toBe('published')
    expect(calls).toEqual([])
  })

  it('未采纳评审副本不可进入推送和发表', async () => {
    const { db, service, article, expected, confirm, calls } = setup()
    const draft = await service.pushDraft(expected)
    const task = db.createReviewTask({ articleId: article.id, articleVersionId: article.currentVersionId, articleVersionNumber: 1, roleIds: [] })
    db.workflow.linkReviewCandidate(article.id, task.id)
    calls.length = 0
    expect((await service.preflight(expected)).ready).toBe(false)
    await expect(service.pushDraft(expected)).rejects.toThrow('备选稿')
    await expect(confirm(draft)).rejects.toThrow('备选稿')
    expect(calls).toEqual([])
  })

  it('IPC 记录标题版本，拒绝缺少确认内容或以旧发布标题请求，按当前预览送出', async () => {
    const { db, service, expected, form, calls } = setup()
    const handlers = new Map<string, (event: never, ...args: unknown[]) => unknown>()
    registerPublishingIpc((channel, run) => handlers.set(channel, run), db, keys, service)
    const invoke = async (channel: string, arg: unknown) => handlers.get('publishing:' + channel)!({} as never, arg)
    await invoke('form:save', form)
    expect(await invoke('form:get', form.articleId)).toMatchObject({ publishTitleVersionId: form.publishTitleVersionId })
    await expect(invoke('wechat:push-draft', { ...expected, appId: undefined })).rejects.toThrow()
    expect(calls).toEqual([])
    const draft = await invoke('wechat:push-draft', expected) as Publication
    expect(draft.status).toBe('draft')
    await expect(invoke('wechat:publish', { publicationId: draft.id })).rejects.toThrow()
    await expect(invoke('wechat:publish', { publicationId: draft.id, expected: { ...expected, publishTitle: '旧标题' } })).rejects.toThrow('标题')
    expect(calls).not.toContain('freepublish/submit')
    await expect(invoke('wechat:publish', { publicationId: draft.id, expected })).resolves.toMatchObject({ status: 'published' })
  })
})

describe('发表请求占位、刷新、续查与人工恢复', () => {
  it('取 token 期间改正文，推草稿及正式发表都不会发送旧载荷', async () => {
    const { service, expected, changeBody, responses, calls } = setup()
    responses.token = () => { changeBody(); return { access_token: 'token' } }
    await expect(service.pushDraft(expected)).resolves.toMatchObject({ status: 'failed', errorMessage: expect.stringContaining('正文已有新版本') })
    expect(calls).toEqual(['token'])
    const second = setup()
    const draft = await second.service.pushDraft(second.expected)
    second.responses.token = () => { second.changeBody(); return { access_token: 'token' } }
    await expect(second.createPublisher().freepublish({ publicationId: draft.id, expected: second.expected }, immediate)).rejects.toThrow('正文已有新版本')
    expect(second.calls).not.toContain('freepublish/submit')
    expect(second.db.getPublication(draft.id)).toEqual(draft)
  })

  it.each(['draft/add', 'freepublish/submit'])('%s 凭证过期重取前后若标题变化，绝不带旧请求自动重试', async (action) => {
    const { db, service, form, expected, responses, calls, confirm } = setup()
    responses[action] = () => {
      db.workflow.saveForm({ ...form, publishTitle: '重新确认' })
      return { errcode: 42001 }
    }
    const draft = await service.pushDraft(expected)
    if (action === 'draft/add') {
      expect(draft.status).toBe('failed')
      await expect(service.retry(draft.id)).rejects.toThrow('标题')
    } else {
      await expect(confirm(draft)).rejects.toThrow('标题')
      expect(db.getPublication(draft.id)?.status).toBe('draft')
    }
    expect(calls.filter(path => path === action)).toHaveLength(1)
  })

  it('仅在微信明确拒绝凭证且确认项未改变时才允许重取凭证', async () => {
    const { service, expected, responses, calls, confirm } = setup()
    for (const key of ['draft/add', 'freepublish/submit']) {
      const success = responses[key]!
      responses[key] = () => { responses[key] = success; return { errcode: 40001 } }
    }
    const draft = await service.pushDraft(expected)
    await expect(confirm(draft)).resolves.toMatchObject({ status: 'published' })
    expect(calls.filter(path => path === 'draft/add')).toHaveLength(2)
    expect(calls.filter(path => path === 'freepublish/submit')).toHaveLength(2)
  })

  it('不完整回执不按成功或明确失败处理，不能直接重复提交', async () => {
    const { service, expected, db, responses, calls, confirm } = setup()
    const draft = await service.pushDraft(expected)
    responses['freepublish/submit'] = () => ({ errcode: 'bad_gateway' })
    await expect(confirm(draft)).rejects.toThrow('回执异常')
    expect(db.getPublication(draft.id)?.status).toBe('unknown')
    await expect(confirm(draft)).rejects.toThrow()
    expect(calls.filter(path => path === 'freepublish/submit')).toHaveLength(1)
  })

  it('续查时不把空状态误判为成功，也不覆盖其他窗口已经登记的结果', async () => {
    const { service, expected, db, responses, confirm } = setup()
    const draft = await service.pushDraft(expected)
    responses['freepublish/get'] = () => ({ publish_status: '' })
    await expect(confirm(draft)).rejects.toThrow('核对发表结果')
    responses['freepublish/get'] = () => {
      db.markPublicationPublished(draft.id, 'https://mp.weixin.qq.com/s/checked')
      return { publish_status: 3 }
    }
    await expect(service.checkFreepublish({ publicationId: draft.id }, immediate)).rejects.toThrow('已有结果')
    expect(db.getPublication(draft.id)).toMatchObject({ status: 'published', publishedUrl: 'https://mp.weixin.qq.com/s/checked' })
  })

  it('两个实例并发提交、一个 ACK 丢失，另一个不能重复提交或覆盖状态；人工核对后不自动重发', async () => {
    const { db, service, createPublisher, expected, responses, calls, confirm } = setup()
    const first = await service.pushDraft(expected)
    const another = await service.pushDraft(expected)
    const input = { publicationId: first.id, expected }
    responses['freepublish/submit'] = () => { throw new Error('ACK lost') }
    await Promise.allSettled([createPublisher().freepublish(input, immediate), createPublisher().freepublish(input, immediate)])
    const unknown = db.getPublication(first.id)!
    expect(unknown.status).toBe('unknown')
    expect(unknown.externalDraftId).toBe(first.externalDraftId)
    expect(unknown.resolution?.publishTask).toBeUndefined()
    await expect(confirm(another)).rejects.toThrow('发表结果待确认')
    await expect(service.pushDraft(expected)).rejects.toThrow('发表结果待确认')
    const verify = { id: unknown.id, note: '已核对微信后台与草稿记录', expectedUpdatedAt: unknown.updatedAt }
    expect(() => service.resolveUnknown({ ...verify, decision: 'not-received' })).toThrow('发表结果待确认')
    expect(() => service.resolveUnknown({ ...verify, note: '', decision: 'not-published' })).toThrow('核对说明')
    const restored = service.resolveUnknown({ ...verify, decision: 'not-published' })
    expect(restored).toMatchObject({ status: 'draft', externalDraftId: first.externalDraftId, resolution: { note: verify.note } })
    expect(calls.filter(path => path === 'freepublish/submit')).toHaveLength(1)
  })

  it('V1 有任务号时仅允许原公众号续查，更新正文不影响核对；不能人工回退或重发', async () => {
    const { db, service, article, changeBody, expected, responses, confirm, calls } = setup()
    const first = await service.pushDraft(expected)
    responses['freepublish/get'] = () => ({ publish_status: 1 })
    await expect(confirm(first)).rejects.toThrow('核对发表结果')
    const next = changeBody()
    const newer = new ArticleLayoutService(db).create({ articleId: article.id, platform: 'wechat' })
    expect((await service.preflight({ articleId: article.id, layoutId: newer.id, appId: 'wx-a', thumbMediaId: 'new',
      publishTitleVersionId: next.currentVersionId })).issues.join()).toContain('发表结果待确认')
    const pending = db.getPublication(first.id)!
    expect(() => service.resolveUnknown({ id: first.id, decision: 'not-published', note: '无效', expectedUpdatedAt: pending.updatedAt })).toThrow('已有发表任务')
    const input = { publicationId: first.id }
    db.saveWechatPublishChannel({ appId: 'wx-b', enabled: true }, Buffer.from('mock'))
    await expect(service.checkFreepublish(input, immediate)).rejects.toThrow('目标公众号已变化')
    db.saveWechatPublishChannel({ appId: 'wx-a', enabled: true }, Buffer.from('mock'))
    responses['freepublish/get'] = () => ({ publish_status: 0, article_id: 'published' })
    await expect(service.checkFreepublish(input, immediate)).resolves.toMatchObject({ status: 'published' })
    await expect(service.checkFreepublish(input, immediate)).rejects.toThrow('已有结果')
    expect(calls.filter(path => path === 'freepublish/submit')).toHaveLength(1)
  })
})
