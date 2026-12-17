import { z } from 'zod'
import { currentDigest } from '../shared/publish-digest.js'
import type { IpcMainInvokeEvent } from 'electron'
import type { AppDatabase } from './database.js'
import type { KeyStore } from './security/key-store.js'
import type { WechatPublishService } from './services/wechat-publish-service.js'

type RegisterHandler = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => void
const id = z.string().uuid()
const channelSchema = z.object({ appId: z.string().trim().min(1).max(100), appSecret: z.string().trim().min(1).max(1000).optional(), enabled: z.boolean() })
const textVersions = { publishTitleVersionId: id.optional(), digestSource: z.enum(['auto', 'manual']).optional(), digestVersionId: id.optional() }
const draftSchema = z.object({ ...textVersions, articleId: id, layoutId: id, publishTitle: z.string().trim().max(32).optional(), thumbMediaId: z.string().trim().max(200).optional(), coverAssetId: id.optional(), author: z.string().trim().max(100).optional(), digest: z.string().trim().max(120).optional(), contentSourceUrl: z.string().trim().url().refine(value => /^https?:\/\//i.test(value), '原文链接仅支持 HTTP 或 HTTPS').optional(), appId: z.string().max(100).optional() })

const confirmedDraftSchema = draftSchema.extend({ appId: z.string().trim().min(1).max(100) })

export function registerPublishingIpc(handle: RegisterHandler, database: AppDatabase, keyStore: KeyStore, service: WechatPublishService): void {
  handle('publishing:wechat:get', () => database.getWechatPublishChannel())
  handle('publishing:wechat:save', async (_event, raw: unknown) => service.configure(async () => {
    const input = channelSchema.parse(raw)
    if (input.enabled) await service.test(input)
    const channel = database.saveWechatPublishChannel(input, input.appSecret ? keyStore.encrypt(input.appSecret) : undefined)
    if (input.enabled) database.workflow.recordVerification('success')
    return { ...channel, ...database.workflow.getVerification() }
  }))
  handle('publishing:wechat:test', (_event, raw?: unknown) => service.configure(() => service.test(raw === undefined ? undefined : channelSchema.parse(raw))))
  handle('publishing:list', () => database.listPublications())
  handle('publishing:wechat:push-draft', (_event, raw: unknown) => service.pushDraft(confirmedDraftSchema.parse(raw)))
  handle('publishing:preflight', (_event, raw: unknown) => service.preflight(draftSchema.parse(raw)))
  handle('publishing:resolve-unknown', (_event, raw: unknown) => service.resolveUnknown(z.object({ id, decision: z.enum(['received', 'not-received', 'unresolved', 'not-published']), note: z.string().trim().min(1).max(2000), expectedUpdatedAt: z.string().max(100), remoteId: z.string().trim().min(1).max(200).optional() }).parse(raw)))
  handle('publishing:retry', (_event, publicationId: string) => service.retry(id.parse(publicationId)))
  handle('publishing:refresh-metrics', (_event, publicationId: string) => service.refreshMetrics(id.parse(publicationId)))
  handle('publishing:form:get', (_event, articleId: string) => {
    const saved = database.workflow.getForm(id.parse(articleId))
    const article = saved && database.getArticle(articleId)
    return saved && article ? { ...saved, ...currentDigest(article, saved) } : saved
  })
  handle('publishing:form:save', (_event, raw: unknown) => {
    const input = z.object({
      ...textVersions, articleId: id, layoutId: z.string().max(100), appId: z.string().max(100), publishTitle: z.string().trim().max(32).optional(), coverAssetId: z.string().max(100), thumbMediaId: z.string().max(200),
      author: z.string().max(100), digest: z.string().max(120), contentSourceUrl: z.string().max(2000)
    }).parse(raw)
    const previous = database.workflow.getForm(input.articleId)
    database.workflow.saveForm({ ...input, importSource: previous?.importSource })
  })
  handle('publishing:wechat:upload-cover', (_event, raw: unknown) => service.uploadAsset(z.object({ assetId: id }).parse(raw).assetId))
  handle('publishing:wechat:publish', (_event, raw: unknown) => service.freepublish(z.object({ publicationId: id, expected: confirmedDraftSchema }).parse(raw)))
  handle('publishing:wechat:check-publish', (_event, raw: unknown) => service.checkFreepublish(z.object({ publicationId: id }).parse(raw)))
  handle('publishing:update', (_event, raw: unknown) => {
    const input = z.object({ id, status: z.literal('published'), publishedUrl: z.string().url().refine(value => /^https?:\/\//i.test(value), '仅支持网页链接') }).parse(raw)
    const record = database.getPublication(input.id)
    if (record?.status === 'unknown' && !record.externalDraftId) {
      throw new Error('请先核对草稿箱并保存核对结果')
    }
    return database.markPublicationPublished(input.id, input.publishedUrl)
  })
  handle('publishing:retro', (_event, raw: unknown) => {
    const input = z.object({ id, goal: z.string().trim().max(2000), result: z.string().trim().max(2000), lesson: z.string().trim().max(2000), metrics: z.object({ reads: z.number().int().nonnegative().max(1e12).optional(), shares: z.number().int().nonnegative().max(1e12).optional(), followers: z.number().int().nonnegative().max(1e12).optional(), conversions: z.number().int().nonnegative().max(1e12).optional(), cutoff: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).optional() }).parse(raw)
    return database.savePublicationRetro(input.id, input)
  })
}
