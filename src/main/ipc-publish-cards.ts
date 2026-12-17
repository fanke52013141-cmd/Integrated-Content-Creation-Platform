import { adoptedArticleImages } from './services/adopted-article-images.js'
import { randomUUID } from 'node:crypto'
import { dialog, nativeImage, shell, type IpcMainInvokeEvent } from 'electron'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { z } from 'zod'
import { CARD_IMPORT_IMAGE_MAX_BYTES, CARD_IMPORT_TOTAL_MAX_BYTES, createCardGroup, orderedCardPages, type CardDelivery, type CardGroup } from '../shared/publish-cards.js'
import type { AppContainer } from './composition-root.js'
import { renderPublishCards } from './services/publish-card-render.js'
import { paginatePublishArticle } from './services/publish-card-pagination.js'
import { exportPublishCardPackage } from './services/publish-card-export.js'

type Handle = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => void
const id = z.string().uuid()
const version = z.string().datetime()
const platform = z.enum(['xiaohongshu', 'wechat-newspic'])
const exchangeLimit = 64_000_000

function imageDataUrl(data: Buffer): string | undefined {
  const mime = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
    : data.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? 'image/jpeg' : undefined
  if (!mime || data.byteLength > CARD_IMPORT_IMAGE_MAX_BYTES || nativeImage.createFromBuffer(data).isEmpty()) return undefined
  return `data:${mime};base64,${data.toString('base64')}`
}

export function registerPublishCardsIpc(handle: Handle, { database, services }: AppContainer): void {
  const { publishCardStore: store, publishCardGeneration: generation, visualAssets, wechatPublishService: wechat } = services
  const delivering = new Set<string>()

  function assertEditable(groupId: string): void {
    if (delivering.has(groupId)) throw new Error('此卡片组正在交付，请等待结果')
  }

  function savedArticle(articleId: string, versionId: string) {
    const article = database.getArticle(id.parse(articleId))
    if (!article || article.currentVersionId !== id.parse(versionId)) throw new Error('文章版本已变化，请重新选择文章')
    database.workflow.assertSaved(article.id)
    return article
  }

  handle('publish-cards:list', () => store.list())
  handle('publish-cards:save', (_event, group: CardGroup) => {
    assertEditable(id.parse(group?.id))
    return store.save(group)
  })
  handle('publish-cards:preview-import', (_event, content: unknown) => store.importJson(z.string().max(exchangeLimit).parse(content)))
  handle('publish-cards:import-package', async () => {
    const result = await dialog.showOpenDialog({ title: '选择发布包的发布信息 JSON', properties: ['openFile'], filters: [{ name: '发布包', extensions: ['json'] }] })
    if (result.canceled || !result.filePaths[0]) return null
    const manifest = await realpath(result.filePaths[0])
    if ((await stat(manifest)).size > exchangeLimit) throw new Error('发布包文件过大')
    const raw: unknown = JSON.parse(await readFile(manifest, 'utf8'))
    if (!raw || typeof raw !== 'object' || !('images' in raw)) return store.importJson(await readFile(manifest, 'utf8'))
    const input = z.object({
      schemaVersion: z.literal(1).optional(), title: z.string().trim().max(120),
      body: z.string().max(4000).default(''), topics: z.string().max(2000).default(''), digest: z.string().max(120).default(''),
      images: z.array(z.string().max(255)).min(1).max(20)
    }).parse(raw)
    const directory = dirname(manifest)
    const group = createCardGroup()
    let total = 0
    for (const name of input.images) {
      if (name !== basename(name) || name.includes(':') || !/\.(png|jpe?g)$/i.test(name)) throw new Error('发布包的图片必须与 JSON 同目录')
      const file = await realpath(join(directory, name))
      if (relative(directory, file) !== name) throw new Error('发布包的图片必须与 JSON 同目录')
      const info = await stat(file)
      total += info.size
      if (!info.isFile() || info.size > CARD_IMPORT_IMAGE_MAX_BYTES || total > CARD_IMPORT_TOTAL_MAX_BYTES) throw new Error('发布包图片超过导入上限')
      const image = imageDataUrl(await readFile(file))
      if (!image) throw new Error(`无法读取图片 ${name}`)
      group.pages.push({ id: randomUUID(), type: 'image', title: '', text: '', image })
    }
    const form = { title: input.title, body: input.body, topics: input.topics, digest: input.digest }
    return { ...group, title: input.title, forms: { xiaohongshu: form, 'wechat-newspic': { ...form } } }
  })
  handle('publish-cards:export-editable', async (_event, incoming: CardGroup) => {
    const group = await store.read(id.parse(incoming?.id))
    if (!group || group.updatedAt !== incoming.updatedAt) throw new Error('请保存卡片组后导出')
    const result = await dialog.showSaveDialog({ defaultPath: '图文卡片组.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (result.canceled || !result.filePath) return null
    const { title, pages, forms } = group
    await writeFile(result.filePath, JSON.stringify({ schemaVersion: 1, kind: 'publish-card-group', title, pages, forms }, null, 2), 'utf8')
    return result.filePath
  })
  handle('publish-cards:paginate-article', (_event, articleId: string, versionId: string) => {
    const article = savedArticle(articleId, versionId)
    const result = paginatePublishArticle(article.rawMarkdown)
    return {
      ...createCardGroup(), ...result, source: { articleId, versionId },
      pages: result.pages.map(page => ({ ...page, id: randomUUID() }))
    } satisfies CardGroup
  })
  handle('publish-cards:generate', async (_event, raw: unknown) => {
    const input = z.object({ articleId: id, versionId: id, providerId: z.string().trim().min(1).max(120), model: z.string().trim().min(1).max(160), angle: z.enum(['update', 'tutorial', 'comparison', 'custom']), customAngle: z.string().trim().max(500).optional() }).parse(raw)
    if (input.angle === 'custom' && !input.customAngle) throw new Error('请输入自定义切入点')
    const article = savedArticle(input.articleId, input.versionId)
    const articleTitle = article.rawMarkdown.match(/^#\s+(.+)$/m)?.[1] ?? '文章'
    const result = await generation.generate({ ...input, articleTitle, markdown: article.rawMarkdown })
    savedArticle(input.articleId, input.versionId)
    return {
      ...createCardGroup(), source: { articleId: article.id, versionId: input.versionId }, title: result.title,
      pages: result.pages.map(page => ({ ...page, id: randomUUID() })),
      forms: { xiaohongshu: result.xiaohongshu, 'wechat-newspic': result.wechatNewspic }
    } satisfies CardGroup
  })
  handle('publish-cards:from-article-images', async (_event, articleId: string, versionId: string) => {
    const article = savedArticle(articleId, versionId)
    const title = article.rawMarkdown.match(/^#\s+(.+)$/m)?.[1] ?? '文章配图'
    const inventory = database.listVisualPacks(article.id).flatMap(pack => database.listVisualAssets(pack.id))
    const form = database.workflow.getForm(article.id)
    const cover = !form?.appId || form.appId === database.getWechatPublishChannel().appId ? form?.coverAssetId : undefined
    const imageAssets = adoptedArticleImages(article.rawMarkdown, inventory, cover)
    const group = createCardGroup()
    let bytes = 0
    for (const asset of imageAssets) {
      const data = await visualAssets.readAssetFile(asset.fileName)
      const image = imageDataUrl(data)
      if (!image) throw new Error('已采用的图片无法用于卡片，请替换为有效的 10MB 以内 PNG 或 JPEG 图片')
      bytes += data.length
      if (group.pages.length === 20 || bytes > CARD_IMPORT_TOTAL_MAX_BYTES) throw new Error('文章配图超过组图容量，请选择本地图片分批导入')
      group.pages.push({ id: randomUUID(), type: 'image', title: '', text: '', image })
    }
    if (!group.pages.length) throw new Error('此文章还没有已采用的图片，请选择封面或将配图应用到正文后再预览')
    savedArticle(articleId, versionId)
    return {
      ...group, title, source: { articleId, versionId },
      forms: { xiaohongshu: { ...group.forms.xiaohongshu, title }, 'wechat-newspic': { ...group.forms['wechat-newspic'], title } }
    } satisfies CardGroup
  })

  handle('publish-cards:deliver', async (_event, raw: unknown) => {
    const input = z.object({ id, updatedAt: version, platform, action: z.enum(['export', 'push']), appId: z.string().max(100).optional() }).parse(raw)
    assertEditable(input.id)
    delivering.add(input.id)
    try {
      const group = await store.read(input.id)
      if (!group || group.updatedAt !== input.updatedAt) throw new Error('卡片组已变化，请重新打开后确认')
      const form = group.forms[input.platform]
      const title = form.title.trim()
      const pages = orderedCardPages(group, input.platform)
      if (!title || !pages.length) throw new Error('请填写标题并选择至少一张图片')
      const empty = pages.findIndex(page => !page.title.trim() && !page.text.trim() && !page.image)
      if (empty >= 0) throw new Error(`第 ${empty + 1} 张卡片为空，请先填写或移除`)
      if (input.platform === 'xiaohongshu' && !form.body.trim()) throw new Error('请填写小红书笔记正文')
      if (input.platform === 'wechat-newspic' && (title.length > 32 || pages.length > 20 || form.digest.length > 120)) {
        throw new Error('小绿书标题最多 32 字，摘要最多 120 字，图片最多 20 张')
      }
      if (input.action === 'push') {
        if (group.source) savedArticle(group.source.articleId, group.source.versionId)
        if (input.platform !== 'wechat-newspic' || !input.appId) throw new Error('请先连接并确认目标公众号')
        if (group.deliveries.some(item => item.platform === input.platform && item.status === 'unknown' && item.appId === input.appId)) {
          throw new Error('上次推送结果待核对，请先检查公众号草稿箱')
        }
      }
      const images = await renderPublishCards(pages)
      const delivery: CardDelivery = {
        id: randomUUID(), platform: input.platform, status: input.action === 'push' ? 'unknown' : 'exported',
        title, form, pageIds: pages.map(page => page.id), pages, createdAt: new Date().toISOString(), groupUpdatedAt: group.updatedAt,
        images: images.map(image => image.fileName)
      }
      if (input.action === 'export') {
        const directory = await exportPublishCardPackage({ ...form, title, images })
        if (!directory) return null
        const result = await store.recordDelivery(group.id, group.updatedAt, { ...delivery, reference: directory })
        await shell.openPath(directory)
        return result
      }
      // Rendering can take time; recheck the article after rendering, before recording or sending.
      if (group.source) savedArticle(group.source.articleId, group.source.versionId)
      await store.recordDelivery(group.id, group.updatedAt, { ...delivery, appId: input.appId })
      let result: { mediaId: string }
      try {
        result = await wechat.pushNewsPicImages({ title, digest: form.digest || undefined, appId: input.appId!, images, beforeDraft: () => {
          if (group.source) savedArticle(group.source.articleId, group.source.versionId)
        } })
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'WechatNewsPicUnknownError') {
          await store.resolveDelivery(group.id, delivery.id, 'failed', error instanceof Error ? error.message : '微信拒绝创建草稿')
        }
        throw error
      }
      return await store.resolveDelivery(group.id, delivery.id, 'pushed', result.mediaId)
    } finally {
      delivering.delete(input.id)
    }
  })
  handle('publish-cards:resolve', (_event, raw: unknown) => {
    const input = z.object({ id, deliveryId: id, status: z.enum(['pushed', 'failed', 'published']), referenceOrUrl: z.string().trim().max(2048).optional() }).parse(raw)
    assertEditable(input.id)
    return store.resolveDelivery(input.id, input.deliveryId, input.status, input.referenceOrUrl)
  })
}
