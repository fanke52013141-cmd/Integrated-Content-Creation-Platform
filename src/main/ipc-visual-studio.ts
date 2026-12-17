import { BrowserWindow, dialog, ipcMain } from 'electron'
import { z } from 'zod'
import type { AppDatabase } from './database.js'
import type { VisualAssetService } from './services/visual-asset-service.js'
import type { VisualStudioQueue } from './services/visual-studio-queue.js'
import type { VisualStudioService } from './services/visual-studio-service.js'
import { beginGenerationChild, endGenerationChild } from './services/generation-registry.js'
import { friendlyIpcAction } from './ipc-errors.js'

const id = z.string().uuid()
const providerIdSchema = z.string().trim().min(1).max(120)
const text = z.string().max(3000)
const reference = z.object({ id, fileName: z.string().max(200), url: z.string().max(400) }).strict()
export const visualStyleInputSchema = z.object({ id: id.optional(), expectedVersionId: id.optional(), name: z.string().trim().min(1).max(100), description: text, colors: text, medium: text, composition: text, avoid: text, references: z.array(reference).max(1), extra: z.array(z.object({ id, name: z.string().max(30), value: z.string().max(500) }).strict()).max(10).optional() }).strict()
const style = visualStyleInputSchema.extend({ id, versionId: id, version: z.number().int().positive(), archived: z.boolean(), createdAt: z.string() })
const picture = z.object({ id, kind: z.enum(['cover','header','inline','release']), slot: z.number().int().min(0).max(1000), subject: z.string().trim().min(1).max(2000), purpose: text, ratio: z.enum(['21:9','16:9','4:3','3:4','1:1']), alt: z.string().max(500), caption: z.string().max(500), priority: z.enum(['required','optional']), anchor: z.object({ versionId: id.optional(), block: z.string().max(200000), occurrence: z.number().int().min(0), placement: z.enum(['before','after','top']) }).strict(), prompt: z.string().max(6000), promptLocked: z.boolean(), included: z.boolean().optional(), promptStale: z.boolean().optional(), approvedAssetSignature: z.string().max(20000).optional(), review: z.object({ verdict: z.enum(['match','weak','mismatch']), reason: z.string().max(300) }).optional(), style: style.optional(), selectedAssetId: id.optional() }).strict()
const plan = z.object({ id, articleId: id, articleVersionId: id, sourceMarkdown: z.string().max(500000), revision: z.number().int().positive(), nextSlot: z.number().int().min(0).max(1001), title: text, reasoning: text, pictures: z.array(picture).max(12), style: style.optional(), promptsStale: z.boolean(), createdAt: z.string() }).strict()
const target = z.object({ providerId: providerIdSchema, model: z.string().trim().min(1).max(160) })
const planRevision = { planId: id, expectedRevision: z.number().int().positive() }

/** 智能配图 IPC；服务与队列实例由组合根创建，这里只注册通道并启动队列与样图的恢复 */
export function registerVisualStudioIpc(database: AppDatabase, assets: VisualAssetService, service: VisualStudioService, queue: VisualStudioQueue): void {
  void queue.initialize().catch(error => console.error('[visual-queue] recovery', error))
  const handle = (name: string, action: (raw: unknown) => unknown) => { ipcMain.handle(`visual-studio:${name}`, (_event, raw: unknown) => friendlyIpcAction(action)(raw)) }
  const run = async <T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = beginGenerationChild('visuals')
    try { return await operation(controller.signal) } finally { endGenerationChild('visuals', controller) }
  }
  const independent = target.extend({ requestId: id, prompt: z.string().trim().min(1).max(6000), ratio: z.enum(['21:9','16:9','4:3','3:4','1:1']), styleId: id.optional(), styleVersionId: id.optional(), quality: z.enum(['auto','low','medium','high','xhigh','max']).optional(), resolution: z.enum(['1k','2k','4k']).optional() }).strict()
  const reuseIndependent = z.union([
    z.object({ id, articleId: id, kind: z.enum(['cover','inline']) }).strict(),
    z.object({ id, articleId: id, pictureId: id, ...planRevision }).strict()
  ])
  handle('independent:list', () => service.independentJobs())
  handle('independent:start', raw => service.startIndependent(independent.parse(raw)))
  handle('independent:recheck', raw => service.recheckIndependent(id.parse(raw)))
  handle('independent:confirm-not-submitted', raw => service.confirmIndependentNotSubmitted(id.parse(raw)))
  handle('independent:reuse', raw => service.reuseIndependent(reuseIndependent.parse(raw)))
  ipcMain.handle('visual-studio:independent:download', (event, raw: unknown) => friendlyIpcAction(async input => {
    const imageId = id.parse(input)
    // Read first so the chooser cannot silently export a missing or uncompleted picture.
    const bytes = await service.readIndependentImage(imageId)
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options = { title: '保存生成的图片', defaultPath: `独立生图-${imageId.slice(0,8)}.png`, filters: [{name:'PNG 图片',extensions:['png']}] }
    const selection = owner ? await dialog.showSaveDialog(owner,options) : await dialog.showSaveDialog(options)
    if (selection.canceled || !selection.filePath) return { canceled: true }
    await service.writeIndependentExport(selection.filePath,bytes)
    return { canceled: false }
  })(raw))
  handle('styles', () => database.visualStudio.styles())
  handle('save-style', raw => database.atomic(() => database.visualStudio.saveStyle(visualStyleInputSchema.parse(raw))))
  handle('archive-style', raw => { const input = z.object({ id, archived: z.boolean() }).parse(raw); database.visualStudio.archive(input.id, input.archived) })
  handle('style-history', raw => database.visualStudio.history(id.parse(raw)))
  handle('import-reference', raw => service.importReference(z.instanceof(ArrayBuffer).parse(raw)))
  handle('reference-from-asset', raw => service.referenceFromAsset(id.parse(raw)))
  handle('analyze-reference', raw => { const input = target.extend({ referenceId: id }).parse(raw); return run(signal => service.analyzeReference(input, signal)) })
  handle('sample-style', raw => { const input = target.extend({ style: visualStyleInputSchema }).parse(raw); return run(signal => service.sampleStyle(input, signal)) })
  handle('samples',()=>database.visualStudio.samples())
  handle('recheck-samples',()=>run(signal=>service.resumeStyleSamples(signal)))
  void service.resumeStyleSamples().catch(error=>console.error('[style-samples] recovery',error))
  handle('default-style', raw => database.visualStudio.defaultStyle(id.parse(raw)))
  handle('bind-style', raw => { const input = z.object({ accountId: id, styleId: id.nullable() }).parse(raw); database.visualStudio.bind(input.accountId,input.styleId) })
  handle('plans', raw => database.visualStudio.plans(id.parse(raw)))
  handle('plan', raw => {
    const input = target.extend({ articleId: id, count: z.union([z.literal('auto'),z.number().int().min(0).max(8)]), density: z.enum(['minimal','standard','rich']), cover: z.boolean(), header: z.boolean(), maxInline: z.number().int().min(0).max(8) }).parse(raw)
    if (input.count !== 'auto' && input.count > input.maxInline) throw new Error('指定数量不能超过正文图上限')
    return run(signal => service.plan(input, signal))
  })
  handle('save-plan', raw => { const input=z.union([plan,z.object({plan,draftRevision:z.number().int().min(0)})]).parse(raw); return 'plan' in input ? service.savePlan(input.plan,input.draftRevision) : service.savePlan(input) })
  handle('draft:get',raw=>database.visualStudio.draft(id.parse(raw)))
  handle('draft:save',raw=>{const input=z.object({plan,expectedRevision:z.number().int().min(0)}).parse(raw);return database.visualStudio.saveDraft(input.plan,input.expectedRevision)})
  handle('draft:discard',raw=>{const input=z.object({planId:id,revision:z.number().int().min(1)}).parse(raw);database.visualStudio.clearDraft(input.planId,input.revision)})
  handle('asset-states',raw=>service.assetStates(id.parse(raw)))
  handle('jobs',raw=>database.visualStudio.jobs(id.parse(raw)))
  const generateInput = target.extend({
    ...planRevision, pictureId: id, referenceMode: z.enum(['image','text']),
    quality: z.enum(['auto','low','medium','high','xhigh','max']).optional(),
    resolution: z.enum(['1k','2k','4k']).optional()
  })
  // count 必须在 IPC 边界明确声明，否则解析时会被静默丢弃。
  const enqueueInput = generateInput.extend({ count: z.number().int().min(1).max(4).optional(), batchId: id.optional() })
  handle('enqueue', raw => queue.enqueue(enqueueInput.parse(raw)))
  handle('control-job',raw=>{const input=z.object({id,action:z.enum(['pause','resume','retry','check-result','confirm-not-submitted','cancel'])}).parse(raw);return queue.control(input.id,input.action)})
  // 注意：ZodObject.extend 只接受 shape 对象；传入 z.object(...) 实例会静默产出错误 schema
  handle('prompts', raw => { const input = target.extend({ ...planRevision, translateToEnglish: z.boolean().optional() }).parse(raw); return run(signal => service.prompts(input, signal)) })
  handle('review', raw => { const input = target.extend(planRevision).parse(raw); return run(signal => service.review(input, signal)) })
  handle('generate', raw => { const input = generateInput.extend({ count: z.literal(1).optional() }).parse(raw); return run(signal => service.generate(input, signal)) })
  handle('select', raw => service.select(z.object({ ...planRevision, pictureId: id, assetId: id, allowOutdated:z.boolean().optional() }).parse(raw)))
  handle('prune-stale', raw => { const input = z.object({ days: z.number().int().min(7).max(365).optional() }).parse(raw ?? {}); return assets.pruneStaleCandidates(input.days) })
  handle('preview', raw => service.preview(id.parse(raw)))
  handle('apply', raw => service.apply(z.object({ ...planRevision, baseVersionId: id }).parse(raw)))
  handle('undo', raw => service.undo(z.object({ planId: id, expectedVersionId: id }).parse(raw)))
}
