import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ImportVisualAssetInput, GenerateVisualAssetInput, EditVisualAssetInput, VisualAsset, VisualAssetKind } from '../../shared/contracts.js'
import type { AppDatabase } from '../database.js'
import type { ModelGateway } from '../gateway/model-gateway.js'
import { pixelSizeForRatio } from '../gateway/image-sizing.js'
import { GatewayError, isCancelledError } from '../gateway/types.js'

/** A restart must never turn an inconclusive provider lookup into permission to pay again. */
function isConfirmedResumeFailure(error: unknown): boolean {
  // An authentication, configuration, parse, or HTTP error describes the lookup,
  // not the remote job. Only an explicit provider task failure is conclusive.
  return error instanceof GatewayError && error.kind === 'ProviderError' && error.message.startsWith('生图任务失败：')
}

/** 从二进制头部嗅探图片扩展名（生图接口可能返回 png 或 jpeg） */
function sniffImageExt(bytes: Uint8Array): string {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return '.png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return '.jpg'
  if (bytes.length > 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return '.webp'
  throw new Error('文件不是可识别的 PNG / JPG / WebP 图片')
}

/** 读取 PNG / JPEG 的像素尺寸，用于在图片资产上记录实际输出大小 */
function readImageSize(bytes: Buffer): string | undefined {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue }
      const marker = bytes[offset + 1]
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        const height = bytes.readUInt16BE(offset + 5)
        const width = bytes.readUInt16BE(offset + 7)
        return `${width}x${height}`
      }
      offset += 2 + bytes.readUInt16BE(offset + 2)
    }
  }
  return undefined
}

/**
 * 视觉图片资产管理：调用生图模型产出图片、从本地导入兜底、登记到 visual_assets 表。
 * 图片文件存放在 userData/images 下，渲染层通过 moliu-asset:// 协议访问。
 */
export class VisualAssetService {
  constructor(
    private readonly database: AppDatabase,
    private readonly gateway: ModelGateway,
    private readonly imagesDir: string
  ) {}

  private async ensureDir(): Promise<void> {
    await mkdir(this.imagesDir, { recursive: true })
  }

  async generate(input: GenerateVisualAssetInput, signal?: AbortSignal, onTaskCreated?: (id: string) => void): Promise<VisualAsset> {
    const pack = this.database.listVisualPacks().find((item) => item.id === input.packId)
    if (!pack) throw new Error('配图方案不存在，请先创建手动配图或生成方案')
    const prompt = input.prompt.trim()
    if (!prompt) throw new Error('提示词为空，无法生成图片')

    await this.ensureDir()
    let taskId: string | undefined
    let result: Awaited<ReturnType<ModelGateway['generateImage']>>
    try {
      result = await this.gateway.generateImage({
        providerId: input.providerId,
        model: input.model,
        prompt,
        ratio: input.ratio,
        size: input.size,
        quality: input.quality ?? 'low',
        resolution: input.resolution ?? '1k',
        background: input.background,
        signal,
        // 任务 id 一拿到就落库：之后即使应用退出/崩溃，重启也能续查这张图
        onTaskCreated: (id) => {
          taskId = id
          onTaskCreated?.(id)
          this.database.createImageTask({
            id,
            providerId: input.providerId,
            model: input.model,
            packId: input.packId,
            kind: input.kind,
            slot: input.slot ?? 0,
            prompt,
            ratio: input.ratio,
            quality: input.quality ?? 'low',
            resolution: input.resolution ?? '1k'
          })
        },
        onProgress: (progress) => {
          if (taskId) this.database.updateImageTaskProgress(taskId, progress)
        }
      })
    } catch (error) {
      // 用户取消/关闭应用时不要把任务标记为失败：任务可能仍在供应商侧生成，
      // 保留 pending 状态，下次启动由 resumePendingTasks 续查
      if (taskId && !isCancelledError(error) && !signal?.aborted) {
        this.database.failImageTask(taskId, error instanceof Error ? error.message : '生图失败')
      }
      throw error
    }
    return this.persistImage({
      packId: input.packId,
      kind: input.kind,
      slot: input.slot,
      prompt,
      requestedSize: input.size,
      background: input.background
    }, result)
  }

  /**
   * 按方案批量补齐未出图的插图与封面（封面 → 文内 → 发布），已有图片的槽位自动跳过，
   * 默认 2 路并发（生图以网络等待为主）。单张失败不影响其它张；取消即停止后续并返回已完成部分。
   * 补齐后若发布表单尚未选定有效封面，则选定本方案的封面资产。
   */
  async generatePackImages(input: {
    packId: string
    providerId: string
    model: string
    quality?: GenerateVisualAssetInput['quality']
    resolution?: GenerateVisualAssetInput['resolution']
    background?: GenerateVisualAssetInput['background']
    concurrency?: number
    signal?: AbortSignal
  }): Promise<{ generated: number; skipped: number; failed: string[]; cancelled: boolean; coverAssetId?: string }> {
    const pack = this.database.listVisualPacks().find((item) => item.id === input.packId)
    if (!pack) throw new Error('配图方案不存在，请先创建手动配图或生成方案')
    const slots = [
      { kind: 'cover' as const, slot: 0, prompt: pack.cover.prompt, ratio: '21:9' },
      ...pack.inlineImages.map((item, index) => ({ kind: 'inline' as const, slot: index, prompt: item.prompt, ratio: item.ratio })),
      ...pack.releaseImages.map((item, index) => ({ kind: 'release' as const, slot: index, prompt: item.prompt, ratio: item.ratio }))
    ].filter((item) => item.prompt.trim())
    const existing = new Set(this.database.listVisualAssets(pack.id).map((asset) => `${asset.kind}:${asset.slot}`))
    const todo = slots.filter((item) => !existing.has(`${item.kind}:${item.slot}`))
    const result = { generated: 0, skipped: slots.length - todo.length, failed: [] as string[], cancelled: false, coverAssetId: undefined as string | undefined }
    const queue = [...todo]
    const label = (kind: VisualAssetKind) => (kind === 'cover' ? '封面' : kind === 'inline' ? '文内图' : '发布图')
    const worker = async (): Promise<void> => {
      for (;;) {
        if (input.signal?.aborted || result.cancelled) { result.cancelled = true; return }
        const item = queue.shift()
        if (!item) return
        try {
          await this.generate({
            packId: pack.id, kind: item.kind, slot: item.slot, prompt: item.prompt,
            providerId: input.providerId, model: input.model,
            ratio: item.ratio || (item.kind === 'cover' ? '21:9' : '1:1'),
            quality: input.quality ?? 'low',
            resolution: input.resolution ?? '1k',
            background: input.background
          }, input.signal)
          result.generated += 1
        } catch (error) {
          if (isCancelledError(error) || input.signal?.aborted) { result.cancelled = true; return }
          result.failed.push(`第 ${item.slot + 1} 张${label(item.kind)}：${(error instanceof Error ? error.message : String(error)).slice(0, 60)}`)
        }
      }
    }
    const limit = Math.max(1, Math.min(4, Math.floor(input.concurrency ?? 2)))
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, () => worker()))

    const assets = this.database.listVisualAssets(pack.id)
    const cover = assets.filter((asset) => asset.kind === 'cover').sort((a, b) => a.slot - b.slot)[0]
    if (cover) {
      const form = this.database.workflow.getForm(pack.articleId)
      const selectedValid = Boolean(form?.coverAssetId && this.database.getVisualAsset(form.coverAssetId))
      if (!selectedValid) {
        this.database.workflow.saveForm({
          articleId: pack.articleId,
          layoutId: form?.layoutId ?? '',
          appId: form?.appId ?? '',
          coverAssetId: cover.id,
          thumbMediaId: form?.thumbMediaId ?? '',
          author: form?.author ?? '',
          digest: form?.digest ?? '',
          contentSourceUrl: form?.contentSourceUrl ?? ''
        })
      }
      result.coverAssetId = (form?.coverAssetId && selectedValid ? form.coverAssetId : cover.id)
    }
    return result
  }
  /**
   * 参考图编辑：把公网图片 URL 与修改提示词交给 /images/edits，
   * 结果与普通生成一样落成本地资产（并记录远端 URL，便于继续改图）。
   */
  async edit(input: EditVisualAssetInput, signal?: AbortSignal, onTaskCreated?: (id: string) => void): Promise<VisualAsset> {
    const pack = this.database.listVisualPacks().find((item) => item.id === input.packId)
    if (!pack) throw new Error('配图方案不存在，请先创建手动配图或生成方案')
    const prompt = input.prompt.trim()
    if (!prompt) throw new Error('修改提示词为空，无法改图')
    let imageUrl = input.imageUrl?.trim() ?? ''
    if (!imageUrl) {
      if (!input.assetId) throw new Error('缺少参考图：请提供图片地址或选择本地图片')
      const asset = this.database.getVisualAsset(input.assetId)
      if (!asset) throw new Error('参考图资产不存在，可能已被删除')
      // 本地图片先上传换公网 URL，编辑接口只接受 URL
      const bytes = await readFile(join(this.imagesDir, asset.fileName))
      imageUrl = await this.gateway.uploadImage({
        providerId: input.providerId,
        bytes,
        fileName: asset.fileName,
        mimeType: asset.fileName.toLowerCase().endsWith('.jpg') ? 'image/jpeg' : 'image/png',
        signal
      })
    } else if (!/^https?:\/\//i.test(imageUrl)) {
      throw new Error('参考图必须是可访问的 http(s) 图片地址')
    }

    await this.ensureDir()
    let taskId: string | undefined
    let result: Awaited<ReturnType<ModelGateway['editImage']>>
    try {
      result = await this.gateway.editImage({
        providerId: input.providerId,
        model: input.model,
        prompt,
        imageUrl,
        // 改图接口实测只吃像素尺寸（传比例会一直卡住）
        size: pixelSizeForRatio(input.ratio ?? '1:1', input.resolution),
        quality: input.quality ?? 'low',
        background: input.background,
        signal,
        onTaskCreated: (id) => {
          taskId = id
          onTaskCreated?.(id)
          this.database.createImageTask({
            id,
            providerId: input.providerId,
            model: input.model,
            packId: input.packId,
            kind: input.kind,
            slot: input.slot ?? 0,
            prompt,
            ratio: input.ratio ?? '1:1',
            quality: input.quality ?? 'low'
          })
        },
        onProgress: (progress) => {
          if (taskId) this.database.updateImageTaskProgress(taskId, progress)
        }
      })
    } catch (error) {
      if (taskId && !isCancelledError(error) && !signal?.aborted) {
        this.database.failImageTask(taskId, error instanceof Error ? error.message : '改图失败')
      }
      throw error
    }
    return this.persistImage({
      packId: input.packId,
      kind: input.kind,
      slot: input.slot,
      prompt,
      requestedSize: pixelSizeForRatio(input.ratio ?? '1:1'),
      background: input.background
    }, result)
  }

  /** 把网关返回的图片数据落盘、登记资产，并把生图任务标记完成 */
  private async persistImage(
    context: { packId: string; kind: VisualAssetKind; slot?: number; prompt: string; requestedSize?: string; background?: 'transparent' },
    result: { base64: string; providerId: string; model: string; costUsd?: number; remoteUrl?: string; taskId?: string }
  ): Promise<VisualAsset> {
    const bytes = Buffer.from(result.base64, 'base64')
    const fileName = `${randomUUID()}${sniffImageExt(bytes)}`
    await writeFile(join(this.imagesDir, fileName), bytes)
    // 供应商回传账单时用实际费用；不回传时回落到模型配置的单张成本（标注为估算）
    const configuredPrice = this.database.getProvider(result.providerId)?.models
      .find((model) => model.modelId === result.model)?.pricePerImage
    const costUsd = result.costUsd ?? configuredPrice
    const costEstimated = result.costUsd === undefined && configuredPrice !== undefined
    try {
      const asset = this.database.saveVisualAsset({
        packId: context.packId,
        kind: context.kind,
        slot: context.slot ?? 0,
        prompt: context.prompt,
        fileName,
        source: 'generated',
        providerId: result.providerId,
        model: result.model,
        // 记录实际输出尺寸（比例制供应商按 ratio 出图，尺寸由它决定）
        size: readImageSize(bytes) ?? context.requestedSize,
        costUsd,
        costEstimated,
        remoteUrl: result.remoteUrl,
        background: context.background
      })
      if (result.taskId) this.database.completeImageTask(result.taskId, asset.id, result.costUsd)
      return asset
    } catch (error) {
      await unlink(join(this.imagesDir, fileName)).catch(() => undefined)
      if (result.taskId) this.database.failImageTask(result.taskId, error instanceof Error ? error.message : '图片保存失败')
      throw error
    }
  }

  /**
   * 应用启动后补查上次没跑完的生图任务：只依赖任务 id 与供应商配置，
   * 完成的直接落成图片资产，失败的写回错误，避免「钱花了图没了」。
   */
  async resumePendingTasks(signal?: AbortSignal): Promise<number> {
    const tasks = this.database.listPendingImageTasks()
    if (!tasks.length) return 0
    await this.ensureDir()
    let restored = 0
    for (const task of tasks) {
      if (signal?.aborted) break
      try {
        const result = await this.gateway.resumeImageTask({
          providerId: task.providerId,
          model: task.model,
          taskId: task.id,
          signal,
          onProgress: (progress) => this.database.updateImageTaskProgress(task.id, progress)
        })
        await this.persistImage({
          packId: task.packId,
          kind: task.kind,
          slot: task.slot,
          prompt: task.prompt
        }, { ...result, providerId: task.providerId, model: task.model })
        restored += 1
      } catch (error) {
        // Connectivity, rate limiting and unexpected provider responses leave the task pending.
        // It can then be queried again without creating a second paid image request.
        if (isConfirmedResumeFailure(error)) this.database.failImageTask(task.id, error instanceof Error ? error.message : '供应商明确拒绝续查')
      }
    }
    return restored
  }

  async importFromFile(input: ImportVisualAssetInput): Promise<VisualAsset> {
    const ext = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].find((value) => input.filePath.toLowerCase().endsWith(value))
    if (!ext) throw new Error('仅支持导入 PNG / JPG / WebP 图片')
    const bytes = await readFile(input.filePath)
    return this.importFromBytes({
      packId: input.packId,
      kind: input.kind,
      slot: input.slot,
      prompt: input.prompt,
      fileName: basename(input.filePath)
    }, bytes)
  }

  /** 渲染层直接上传文件内容（沙箱下拿不到本地路径） */
  async importFromData(input: { packId: string; kind: VisualAssetKind; slot?: number; prompt: string; fileName: string; data: ArrayBuffer }): Promise<VisualAsset> {
    return this.importFromBytes({
      packId: input.packId,
      kind: input.kind,
      slot: input.slot,
      prompt: input.prompt,
      fileName: input.fileName
    }, Buffer.from(input.data))
  }

  private async importFromBytes(input: { packId: string; kind: VisualAssetKind; slot?: number; prompt: string; fileName: string }, bytes: Buffer): Promise<VisualAsset> {
    const pack = this.database.listVisualPacks().find((item) => item.id === input.packId)
    if (!pack) throw new Error('配图方案不存在，请先创建手动配图或生成方案')
    if (!bytes.length) throw new Error('图片内容为空')
    if (bytes.length > 10 * 1024 * 1024) throw new Error('图片超过 10MB，请压缩后再导入')
    const ext = sniffImageExt(bytes)
    // 仅接受 png/jpg：公众号素材接口不接受 webp，避免下游上传失败
    if (!['.png', '.jpg'].includes(ext)) throw new Error('仅支持导入 PNG / JPG 图片')

    await this.ensureDir()
    const fileName = `${randomUUID()}${ext}`
    await writeFile(join(this.imagesDir, fileName), bytes)
    try { return this.database.saveVisualAsset({
      packId: input.packId,
      kind: input.kind,
      slot: input.slot ?? 0,
      prompt: input.prompt.trim(),
      fileName,
      source: 'imported'
    }) } catch (error) { await unlink(join(this.imagesDir, fileName)).catch(() => undefined); throw error }
  }

  async removeAsset(id: string): Promise<void> {
    const asset = this.database.getVisualAsset(id)
    if (!asset) return
    if (this.database.workflow.isAssetReferenced(asset.fileName)) throw new Error('图片仍被正文、草稿或历史排版引用，请先移除引用后再删除')
    this.database.removeVisualAsset(id)
    try {
      await unlink(join(this.imagesDir, asset.fileName))
    } catch {
      // 文件可能已被手动清理，忽略
    }
  }

  /** 删除整个视觉包时清理其下所有图片文件 */
  async removePackAssets(packId: string): Promise<void> {
    if (this.database.visualStudio.jobs(packId).some(j=>['queued','running','recovering'].includes(j.status))) throw new Error('方案还有生成任务，请先暂停任务再删除')
    const assets = this.database.listVisualAssets(packId)
    if (assets.some(asset => this.database.workflow.isAssetReferenced(asset.fileName))) throw new Error('配图方案中的图片仍被文章引用，不能删除')
    for (const asset of assets) {
      try {
        await unlink(join(this.imagesDir, asset.fileName))
      } catch {
        // ignore
      }
    }
  }

  async readAssetFile(fileName: string): Promise<Buffer> {
    const safe = basename(fileName)
    return readFile(join(this.imagesDir, safe))
  }

  /**
   * 清理超期未选用的候选图（PRD-配图三件套 §7：定稿后 30 天自动清理，可开关）。
   * 只删「创建超过 N 天、未被文章/草稿/排版引用、且没有被任何方案选中」的候选；
   * 已选用（selectedAssetId）与被引用的资产绝不触碰。返回清理数量供 UI 提示。
   */
  async pruneStaleCandidates(days = 30): Promise<{ removed: number }> {
    const cutoff = Date.now() - days * 86_400_000
    const selected = new Set<string>()
    for (const pack of this.database.listVisualPacks()) {
      for (const plan of this.database.visualStudio.plans(pack.articleId)) {
        for (const picture of plan.pictures) if (picture.selectedAssetId) selected.add(picture.selectedAssetId)
      }
    }
    let removed = 0
    for (const asset of this.database.listVisualAssets()) {
      if (new Date(asset.createdAt).getTime() >= cutoff) continue
      if (selected.has(asset.id)) continue
      if (this.database.workflow.isAssetReferenced(asset.fileName)) continue
      this.database.removeVisualAsset(asset.id)
      try {
        await unlink(join(this.imagesDir, asset.fileName))
      } catch {
        // 文件可能已被手动清理，记录不受影响
      }
      removed += 1
    }
    return { removed }
  }
}

export type { VisualAssetKind }
