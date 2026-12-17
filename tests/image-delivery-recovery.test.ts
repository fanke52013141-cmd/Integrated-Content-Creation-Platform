import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ModelGateway } from '../src/main/gateway/model-gateway.js'
import { registerIpc } from '../src/main/ipc.js'
import type { AppContainer } from '../src/main/composition-root.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import { VisualAssetService } from '../src/main/services/visual-asset-service.js'
import { VisualStudioQueue } from '../src/main/services/visual-studio-queue.js'
import { VisualStudioService } from '../src/main/services/visual-studio-service.js'
import type { VisualEnqueueResult } from '../src/shared/visual-studio.js'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, payload: unknown) => unknown>())
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: (event: unknown, payload: unknown) => unknown) => handlers.set(name, handler) }
}))
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQmG36HwADfwHg2WmMcAAAAABJRU5ErkJggg=='
const API = 'https://image-provider.invalid/v1/images/generations'
const CDN = 'https://assets.invalid/picture.png?signature=fixture-private'
const KEY = 'fixture-api-key'
const providerId = 'image-provider'
const model = 'gpt-image-2-fixture'
const cleanup: Array<() => void> = []
afterEach(() => {
  cleanup.splice(0).reverse().forEach(close => close())
  handlers.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function fixture(params?: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'moliu-delivery-recovery-'))
  const db = new AppDatabase(join(dir, 'moliu.db'))
  cleanup.push(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  db.saveProvider({
    id: providerId, displayName: '测试中转', baseUrl: 'https://image-provider.invalid/v1',
    protocol: 'openai-compatible', defaultModel: model, isRelay: true, enabled: true,
    capabilities: { chat: false, jsonMode: false, streaming: false, vision: false, image: true },
    models: [{ modelId: model, displayName: model, kind: 'image', isDefault: true, enabled: true, reasoningVariants: [], params }]
  })
  const gateway = new ModelGateway(db, { read: () => KEY } as unknown as KeyStore)
  const images = join(dir, 'images')
  const assets = new VisualAssetService(db, gateway, images)
  const service = new VisualStudioService(db, gateway, assets, images)
  const queue = new VisualStudioQueue(db, service, assets)
  const article = db.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 文章\n\n正文。' })
  const pack = db.createManualVisualPack(article.id)
  const pictureId = crypto.randomUUID()
  db.visualStudio.create({
    id: pack.id, articleId: article.id, articleVersionId: article.currentVersionId, sourceMarkdown: article.rawMarkdown,
    revision: 1, nextSlot: 1, title: '配图', reasoning: '', promptsStale: false, createdAt: new Date().toISOString(),
    pictures: [{
      id: pictureId, kind: 'inline', slot: 0, ratio: '16:9', subject: '图', purpose: '说明主题', alt: '示意图', caption: '',
      anchor: { block: '正文。', occurrence: 0, placement: 'after' }, prompt: '画一支铅笔', promptLocked: false, priority: 'required'
    }]
  })
  await queue.initialize()
  registerIpc({
    database: db, gateway, operationGate: { run: (action: () => unknown) => action() },
    services: { visualAssets: assets, visualStudio: service, visualStudioQueue: queue }
  } as unknown as AppContainer)
  const input = { planId: pack.id, pictureId, expectedRevision: 1, providerId, model, referenceMode: 'text' }
  return {
    db, gateway, images, pack,
    enqueue: () => handlers.get('visual-studio:enqueue')!(null, input) as VisualEnqueueResult,
    action: (id: string, action: string) => handlers.get('visual-studio:control-job')!(null, { id, action }),
    wait: (id: string, status: string) => vi.waitFor(() => expect(db.visualStudio.job(id).status).toBe(status))
  }
}

function transport(...responses: Response[]) {
  const fetch = vi.fn(async (_url: string, _opts?: RequestInit) => {
    const response = responses.shift()
    if (!response) throw new Error('Unexpected extra call in image recovery test')
    return response
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('智能配图账户计费与结果续查（生产 IPC → 队列 → 网关 → SQLite 和资产文件）', () => {
  it('同步图片地址 HTTP 403：无图、未知、不重复提交，也不把 Key 发给 CDN', async () => {
    const s = await fixture({ imageMode: 'pixel-sync' })
    const fetch = transport(Response.json({ data: [{ url: CDN }] }), new Response('forbidden', { status: 403 }))
    const queued = s.enqueue()
    await s.wait(queued.id, 'unknown')
    const job = s.db.visualStudio.job(queued.id)
    expect(job.remoteTaskId).toBeUndefined()
    expect(job.error).toContain('图片地址拒绝访问或已失效（HTTP 403）')
    expect(job.error).not.toContain('fixture-private')
    expect(s.db.listModelCalls(providerId)[0]).toMatchObject({ success: false, errorKind: 'NetworkError' })
    expect(s.db.listVisualAssets()).toHaveLength(0)
    expect(s.enqueue()).toMatchObject({ id: queued.id, addedCount: 0 })
    await expect(s.action(queued.id, 'retry')).rejects.toThrow('先核对')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[0]).toEqual([API, expect.objectContaining({ method: 'POST', redirect: 'manual' })])
    expect(fetch.mock.calls[1]).toEqual([CDN, expect.not.objectContaining({ headers: expect.anything() })])
  })

  it('同一个同步回包提供有效 Base64 时不下载可能失效的地址，图片实际落盘', async () => {
    const s = await fixture({ imageMode: 'pixel-sync', imageResponseFormat: 'b64_json' })
    const fetch = transport(Response.json({ data: [{ url: CDN, b64_json: PNG }] }))
    const { id } = s.enqueue()
    await s.wait(id, 'completed')
    const job = s.db.visualStudio.job(id)
    const asset = s.db.getVisualAsset(job.assetId!)!
    expect(readFileSync(join(s.images, asset.fileName))).toEqual(Buffer.from(PNG, 'base64'))
    expect(fetch).toHaveBeenCalledOnce()
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ response_format: 'b64_json', size: '1536x1024' })
  })

  it.each([503, 307, 429])('像素接口 HTTP %i 不自动重发 POST', async (status) => {
    const s = await fixture({ imageMode: 'pixel-sync' })
    const fetch = transport(new Response('fixture', { status, headers: { Location: API } }))
    const { id } = s.enqueue()
    await s.wait(id, 'unknown')
    expect(fetch).toHaveBeenCalledOnce()
    expect(s.db.listModelCalls(providerId)[0].success).toBe(false)
  })

  it.each([
    { status: 'processing' }, { id: 'just-an-http-request-id' }, { data: [{ b64_json: 'bm90IGFuIGltYWdl' }] }, null
  ])('供应商给了 HTTP 200、却没有可用产物时保持待核对：%j', async payload => {
    const s = await fixture()
    const fetch = transport(Response.json(payload))
    const { id } = s.enqueue()
    await s.wait(id, 'unknown')
    expect(s.db.listVisualAssets()).toHaveLength(0)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('无状态但有 task_id 的回执可续查；异步结果内的 Base64 可真实保存', async () => {
    const s = await fixture()
    const fetch = transport(
      Response.json({ id: 'unrelated', task_id: 'image-task-1' }),
      Response.json({ status: 'completed', result: { data: [{ b64_json: PNG, url: CDN }] }, billing: { cost_usd: '0.02' } })
    )
    const { id } = s.enqueue()
    await s.wait(id, 'completed')
    const job = s.db.visualStudio.job(id)
    expect(job.remoteTaskId).toBe('image-task-1')
    expect(s.db.getImageTask(job.remoteTaskId!)).toMatchObject({ status: 'completed', assetId: job.assetId })
    expect(s.db.getVisualAsset(job.assetId!)).toMatchObject({ costUsd: 0.02, source: 'generated' })
    expect(fetch.mock.calls.map(([url, opts]) => [url, opts?.method ?? 'GET'])).toEqual([[API, 'POST'], [API + '/image-task-1', 'GET']])
  })

  it.each([false, true])('供应商明确 failed 的初次回执或后续轮询不会记成待核对：poll=%s', async poll => {
    const s = await fixture()
    const rejected = Response.json({ task_id: 'terminal-id', status: 'failed', error: { message: '生成被供应商拒绝' } })
    const fetch = poll ? transport(Response.json({ task_id: 'terminal-id', status: 'queued' }), rejected) : transport(rejected)
    const { id } = s.enqueue()
    await s.wait(id, 'failed')
    expect(s.db.visualStudio.job(id).error).toBe('生图任务失败：生成被供应商拒绝')
    expect(s.db.getImageTask('terminal-id')).toMatchObject({ status: 'failed', error: '生图任务失败：生成被供应商拒绝' })
    expect(s.db.listPendingImageTasks()).toHaveLength(0)
    expect(fetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1)
  })

  it('已知任务查询失败后，用户点续查只 GET 原任务、清除原错误并恢复文件', async () => {
    const s = await fixture()
    const fetch = transport(
      Response.json({ id: 'recoverable-id', status: 'queued' }),
      Response.json({ message: '查询暂时无权' }, { status: 403 }),
      Response.json({ status: 'completed', data: [{ b64_json: PNG }] })
    )
    const { id } = s.enqueue()
    await s.wait(id, 'unknown')
    expect(s.db.getImageTask('recoverable-id')).toMatchObject({ status: 'pending', error: expect.stringContaining('原生图任务查询未能确认结果') })
    await s.action(id, 'check-result')
    await s.wait(id, 'completed')
    const row = s.db.getImageTask('recoverable-id')!
    expect(row.error).toBeUndefined()
    expect(readFileSync(join(s.images, s.db.getVisualAsset(row.assetId!)!.fileName))).toEqual(Buffer.from(PNG, 'base64'))
    expect(fetch.mock.calls.map(([url, opts]) => [url, opts?.method ?? 'GET'])).toEqual([
      [API, 'POST'], [API + '/recoverable-id', 'GET'], [API + '/recoverable-id', 'GET']
    ])
  })

  it('完成时下载地址失效，允许有限次续查拿新地址，不新建收费任务', async () => {
    const s = await fixture()
    vi.useFakeTimers()
    const replacement = 'https://assets.invalid/new.png'
    const fetch = transport(
      Response.json({ id: 'refreshable-id', status: 'queued' }),
      Response.json({ status: 'completed', result: { url: CDN } }),
      new Response('forbidden', { status: 403 }),
      Response.json({ status: 'completed', result: { url: replacement } }),
      new Response(Uint8Array.from(Buffer.from(PNG, 'base64')))
    )
    const result = s.gateway.generateImage({providerId,model,prompt:'画一支铅笔'})
    const resolved = expect(result).resolves.toMatchObject({ base64: PNG, taskId: 'refreshable-id', remoteUrl: replacement })
    await vi.runAllTimersAsync()
    await resolved
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([API, API + '/refreshable-id', CDN, API + '/refreshable-id', replacement])
    expect(fetch.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1)
  })

  it('任务完成但暂时没有返回产物：多查一次而不误判失败或重新提交', async () => {
    const s = await fixture()
    vi.useFakeTimers()
    const fetch = transport(
      Response.json({ task_id: 'incomplete', status: 'processing' }),
      Response.json({ status: 'completed' }),
      Response.json({ status: 'completed', result: { b64_json: PNG } })
    )
    const result = s.gateway.generateImage({providerId,model,prompt:'画一支铅笔'})
    const resolved = expect(result).resolves.toMatchObject({base64:PNG,taskId:'incomplete'})
    await vi.runAllTimersAsync()
    await resolved
    expect(fetch.mock.calls.map(([url, opts]) => [url, opts?.method ?? 'GET'])).toEqual([
      [API, 'POST'], [API + '/incomplete', 'GET'], [API + '/incomplete', 'GET']
    ])
  })

  it('HTTP 200 下载的是 HTML 错误页时不落盘、台账不假报成功', async () => {
    const s = await fixture()
    const fetch = transport(Response.json({ data: [{ url: CDN }] }), new Response('<html>访问确认</html>'))
    const { id } = s.enqueue()
    await s.wait(id, 'unknown')
    expect(s.db.listModelCalls(providerId)[0]).toMatchObject({ success: false, errorKind: 'ParseError' })
    expect(s.db.visualStudio.job(id).error).toContain('未下载到可识别的图片')
    expect(s.db.listVisualAssets()).toHaveLength(0)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('已过期的原任务没有可见结果，并不等于供应商明确生成失败', async () => {
    const s = await fixture()
    const fetch = transport(Response.json({ task_id: 'expired-id' }), Response.json({ status: 'expired' }))
    const { id } = s.enqueue()
    await s.wait(id, 'unknown')
    expect(s.db.getImageTask('expired-id')?.status).toBe('pending')
    expect(s.db.visualStudio.job(id).error).toContain('原任务记录已过期')
    await expect(s.action(id, 'retry')).rejects.toThrow('先核对')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('空提示词明确校验失败可算端点可达，不把模型无效或任务明确失败算通过', async () => {
    const s = await fixture()
    const fetch = transport(
      Response.json({ error: { message: '提示词不能为空' } }, { status: 400 }),
      Response.json({ error: { message: '参数错误：模型不可用' } }, { status: 400 }),
      Response.json({ status: 'failed', error: { message: '生成被供应商拒绝' } })
    )
    const input = { providerId, baseUrl: 'https://image-provider.invalid/v1', model, mode: 'image' as const }
    await expect(s.gateway.testDraft(input)).resolves.toMatchObject({ message: expect.stringContaining('未验证实图') })
    await expect(s.gateway.testDraft(input)).rejects.toThrow('模型不可用')
    await expect(s.gateway.testDraft(input)).rejects.toThrow('生成被供应商拒绝')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('完成回执连续缺图时自动续查有硬上限，保留原任务供之后手动恢复', async () => {
    const s = await fixture()
    vi.useFakeTimers()
    const fetch = transport(
      Response.json({ task_id: 'no-image' }),
      Response.json({ status: 'completed' }),
      Response.json({ status: 'completed' })
    )
    const attempt = s.gateway.generateImage({ providerId, model, prompt: '画一支铅笔' })
    const rejected = expect(attempt).rejects.toMatchObject({ imageResultPending: true, retryable: false })
    await vi.runAllTimersAsync()
    await rejected
    expect(fetch.mock.calls.map(([, options]) => options?.method ?? 'GET')).toEqual(['POST', 'GET', 'GET'])
    expect(s.db.listModelCalls(providerId)[0]).toMatchObject({ success: false, errorKind: 'ParseError' })
    expect(s.db.aggregateModelUsage({ taskId: 'no-image' })).toHaveLength(1)
  })

  it('损坏的 PNG 不能仅凭文件头被认作成功', async () => {
    const s = await fixture()
    const truncated = Buffer.from(PNG, 'base64').subarray(0, 40).toString('base64')
    const fetch = transport(Response.json({ data: [{ b64_json: truncated }] }))
    const { id } = s.enqueue()
    await s.wait(id, 'unknown')
    expect(s.db.listModelCalls(providerId)[0].success).toBe(false)
    expect(s.db.listVisualAssets()).toHaveLength(0)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('供应商返回了其他任务的图片，不能登记到当前任务', async () => {
    const s = await fixture()
    const fetch = transport(
      Response.json({ task_id: 'wanted' }),
      Response.json({ task_id: 'other', status: 'completed', data: [{ b64_json: PNG }] })
    )
    const { id } = s.enqueue()
    await s.wait(id, 'unknown')
    expect(s.db.visualStudio.job(id).error).toContain('任务标识不匹配')
    expect(s.db.listVisualAssets()).toHaveLength(0)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('独立生图也会锁定未知请求，原任务明确失败后才允许重新创建', async () => {
    await fixture()
    const fetch = transport(
      Response.json({ task_id: 'standalone-1' }), Response.json({}, { status: 503 }),
      Response.json({ status: 'failed', error: { message: '供应商拒绝' } })
    )
    const start = handlers.get('visual-studio:independent:start')!
    const check = handlers.get('visual-studio:independent:recheck')!
    const requestId = crypto.randomUUID()
    const input = { requestId, providerId, model, prompt: '一支笔', ratio: '1:1' }
    await expect(start(null, input)).resolves.toMatchObject({ status: 'unknown', remoteTaskId: 'standalone-1' })
    await expect(start(null, { ...input, requestId: crypto.randomUUID() })).rejects.toThrow('不会重复提交')
    await expect(check(null, requestId)).resolves.toMatchObject({ status: 'failed', error: '生图任务失败：供应商拒绝' })
    expect(fetch.mock.calls.map(([, options]) => options?.method ?? 'GET')).toEqual(['POST', 'GET', 'GET'])
  })

  it('已保存的纯生图配置点击测试时只探测一次，空提示词校验不代表验证了实图', async () => {
    await fixture()
    const fetch = transport(Response.json({ error: { message: '提示词不能为空' } }, { status: 400 }))
    await expect(handlers.get('providers:test')!(null, providerId)).resolves.toMatchObject({
      ok: true, message: expect.stringContaining('未验证实图')
    })
    expect(fetch).toHaveBeenCalledExactlyOnceWith(API, expect.objectContaining({ method: 'POST', redirect: 'manual' }))
  })

  it.each([true, false])('混合配置中任一通道失败都不能标为验证通过：文本正常=%s', async textOk => {
    const s = await fixture()
    const provider = s.db.getProvider(providerId)!
    s.db.saveProvider({ ...provider, models: [...provider.models, {
      modelId: 'chat-default', displayName: '文本', kind: 'text', isDefault: true, enabled: true, reasoningVariants: []
    }] }, Buffer.from('placeholder'))
    const chat = textOk
      ? Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
      : Response.json({ error: { message: '文本模型不可用' } }, { status: 400 })
    const fetch = transport(chat, Response.json({ status: 'failed', error: { message: '图像模型不可用' } }))
    await expect(handlers.get('providers:test')!(null, providerId)).resolves.toMatchObject({
      ok: false, message: expect.stringContaining(textOk ? '图像模型不可用' : '文本模型不可用')
    })
    expect(s.db.getProvider(providerId)?.verification).toMatchObject({ lastTestStatus: 'failure', verified: false })
    expect(fetch.mock.calls.filter(([url]) => url === API)).toHaveLength(textOk ? 1 : 0)
  })
})
