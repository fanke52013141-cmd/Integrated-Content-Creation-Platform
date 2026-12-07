import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ArticleLayoutService } from '../src/main/services/article-layout-service.js'
import { WechatPublishService } from '../src/main/services/wechat-publish-service.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { VisualAssetService } from '../src/main/services/visual-asset-service.js'

const databases: AppDatabase[] = []

function database(): AppDatabase {
  const value = new AppDatabase(':memory:')
  databases.push(value)
  return value
}

function service(db: AppDatabase): WechatPublishService {
  db.saveWechatPublishChannel({ appId: 'wx-expected', enabled: true }, Buffer.from('secret'))
  return new WechatPublishService(
    db,
    { readWechatPublishSecret: () => 'secret' } as unknown as KeyStore,
    { readAssetFile: async () => Buffer.from('image') } as unknown as VisualAssetService,
    'https://wechat.test'
  )
}

afterEach(() => {
  for (const value of databases.splice(0)) value.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('公众号发布标题覆盖', () => {
  it('校验、交付快照和微信草稿请求始终使用发布标题', async () => {
    const db = database()
    const article = db.saveArticle({ rawMarkdown: '# 原始排版标题\n\n正文', source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })
    const layout = new ArticleLayoutService(db).create({ articleId: article.id, platform: 'wechat' })
    const publisher = service(db)
    const bodies: Array<{ articles: Array<{ title: string }> }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, input?: RequestInit) => {
      if (url.includes('/token?')) return Response.json({ access_token: 'token', expires_in: 7200 })
      bodies.push(JSON.parse(String(input?.body)))
      return Response.json({ media_id: 'draft-1' })
    }))

    const publication = await publisher.pushDraft({
      articleId: article.id,
      layoutId: layout.id,
      thumbMediaId: 'cover-media-id',
      publishTitle: '发布时改写的标题'
    })

    expect(publication.title).toBe('发布时改写的标题')
    expect(publication.snapshot?.input.publishTitle).toBe('发布时改写的标题')
    expect(bodies[0]?.articles[0]?.title).toBe('发布时改写的标题')
    expect((await publisher.preflight({ articleId: article.id, layoutId: layout.id, thumbMediaId: 'cover-media-id', publishTitle: '预检标题' })).title).toBe('预检标题')
  })
})

describe('小绿书内存图片交付', () => {
  it('校验已确认的公众号、逐张传永久素材，并保持图片顺序', async () => {
    const db = database()
    const publisher = service(db)
    const draftBodies: Array<{ articles: Array<{ image_info: { image_list: Array<{ image_media_id: string }> } }> }> = []
    let upload = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, input?: RequestInit) => {
      if (url.includes('/token?')) return Response.json({ access_token: 'token', expires_in: 7200 })
      if (url.includes('/add_material?')) return Response.json({ media_id: `image-${++upload}` })
      if (url.includes('/draft/add?')) {
        draftBodies.push(JSON.parse(String(input?.body)))
        return Response.json({ media_id: 'newspic-draft' })
      }
      return new Response('{}', { status: 404 })
    }))

    const result = await publisher.pushNewsPicImages({
      appId: 'wx-expected',
      title: '三张图讲清楚 AI 工作流',
      digest: '可选摘要',
      images: [
        { fileName: 'first.png', data: Buffer.from('first') },
        { fileName: 'second.jpg', data: Buffer.from('second') }
      ]
    })

    expect(result).toEqual({ mediaId: 'newspic-draft', count: 2 })
    expect(draftBodies[0]?.articles[0]?.image_info.image_list).toEqual([
      { image_media_id: 'image-1' },
      { image_media_id: 'image-2' }
    ])
  })

  it('提交后连接中断时给出可识别的待核对错误', async () => {
    const db = database()
    const publisher = service(db)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/token?')) return Response.json({ access_token: 'token', expires_in: 7200 })
      if (url.includes('/add_material?')) return Response.json({ media_id: 'image-1' })
      throw new Error('socket reset')
    }))

    await expect(publisher.pushNewsPicImages({
      appId: 'wx-expected', title: '待核对的图片草稿', images: [{ fileName: 'first.png', data: Buffer.from('first') }]
    })).rejects.toMatchObject({ name: 'WechatNewsPicUnknownError' })
  })
})
