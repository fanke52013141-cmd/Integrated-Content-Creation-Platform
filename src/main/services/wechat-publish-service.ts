import { createHash } from 'node:crypto'
import { basename, extname } from 'node:path'
import type { DeliveryCheck, Publication, PublicationSnapshot, PushWechatDraftInput, SaveWechatPublishChannelInput, VisualAsset } from '../../shared/contracts.js'
import type { AppDatabase } from '../database.js'
import type { KeyStore } from '../security/key-store.js'
import type { VisualAssetService } from './visual-asset-service.js'
import { localAssetNames, localAssetName } from './local-assets.js'
import { formatViolations, validateWechatLayout } from './layout-validator.js'

interface WechatResponse { media_id?: string; url?: string; errcode?: number; errmsg?: string; access_token?: string; expires_in?: number; list?: Array<Record<string, unknown>>; publish_id?: string; publish_status?: number; article_id?: string; fail_idx?: number; article_detail?: { item?: Array<{ article_url?: string }> } }
export class WechatRejectedError extends Error {}
/** 请求已经可能到达微信，但客户端未能取得可确认结果。调用方必须让用户核对草稿箱。 */
export class WechatNewsPicUnknownError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WechatNewsPicUnknownError'
  }
}
/** 轮询窗口内公众号侧还没出结果：记录已落 unknown（可续查），外层不得覆盖为 failed */
class PublishPendingError extends Error {}
const MIME_BY_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }

/**
 * 从 PNG/JPEG 二进制头部读取像素尺寸（正文本地图只允许 PNG/JPG，见 MIME_BY_EXT）。
 *
 * 为什么要解析：官方宽度检测采用"已加载图片优先 + data-w 占位兜底"策略，
 * 建议 img 携带 data-w（原始像素宽），否则固定宽度图可能被误报溢出。
 * 上传前本就持有图片字节，顺手从头部解析，不引入任何图片库依赖。
 * 解析不出（损坏/异形格式）返回 null，调用方跳过即可，不阻塞上传链路。
 */
/**
 * 构造 newspic 草稿请求的 articles 体（独立导出便于测试）。
 * 图片数组顺序即展示顺序，首张即封面；digest 留空时不带该字段（微信自动抓取）。
 */
export function buildNewsPicDraftArticles(input: { title: string; digest?: string; mediaIds: string[] }): Array<Record<string, unknown>> {
  return [{
    article_type: 'newspic',
    title: input.title.trim(),
    ...(input.digest?.trim() ? { digest: input.digest.trim() } : {}),
    image_info: { image_list: input.mediaIds.map(imageMediaId => ({ image_media_id: imageMediaId })) },
    need_open_comment: 0,
    only_fans_can_comment: 0
  }]
}

export function imageDimensionsFromBuffer(bytes: Uint8Array): { width: number; height: number } | null {
  // PNG：8 字节签名 + IHDR 块，宽高在固定偏移 16/20（大端）
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const width = view.getUint32(16)
    const height = view.getUint32(20)
    return width > 0 && height > 0 ? { width, height } : null
  }
  // JPEG：SOI(FFD8) 后逐段扫描，SOF0/1/2（0xC0-0xCF，排除 C4/C8/CC 段）里是高宽
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 <= bytes.length) {
      if (bytes[offset] !== 0xff) break
      const marker = bytes[offset + 1]
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6]
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8]
        return width > 0 && height > 0 ? { width, height } : null
      }
      offset += 2 + length
    }
  }
  return null
}

/** 请求失败不打印 URL（token/secret 在查询参数内）。写入结果未知时禁止盲目重试。 */
export class WechatPublishService {
  private tokenCache: { appId: string; configVersion: string; token: string; expiresAt: number } | null = null
  private pushing = false
  private configurationBusy = false
  private uploading = 0
  /** 是否有进行中的公众号操作（推送、发表、上传、更换连接）；关窗驻留与恢复数据前据此判断 */
  get busy(): boolean { return this.pushing || this.uploading > 0 || this.configurationBusy }
  async configure<T>(operation: () => Promise<T>): Promise<T> {
    if (this.pushing || this.uploading || this.configurationBusy) throw new Error('公众号操作进行中，请完成后再更换连接')
    this.configurationBusy = true
    try { return await operation() } finally { this.configurationBusy = false }
  }

  constructor(private readonly database: AppDatabase, private readonly keyStore: KeyStore, private readonly visualAssets: VisualAssetService, private readonly apiBase = 'https://api.weixin.qq.com', private readonly renderCheck?: (html: string) => Promise<Array<{ message: string }>>) {}

  async test(input?: SaveWechatPublishChannelInput): Promise<{ ok: true; latencyMs: number; message: string }> {
    const started = performance.now()
    if (input) {
      const saved = this.database.getWechatPublishChannel()
      if (input.appId !== saved.appId && !input.appSecret?.trim()) throw new Error('更换公众号时请填写新的 AppSecret')
      const secret = input.appSecret?.trim() || this.keyStore.readWechatPublishSecret()
      await this.fetchToken(input.appId.trim(), secret)
    } else {
      try { await this.token(true); this.database.workflow.recordVerification('success') }
      catch (error) { this.database.workflow.recordVerification('failure', errorMessage(error)); throw error }
    }
    return { ok: true, latencyMs: Math.round(performance.now() - started), message: input ? '当前表单凭证验证成功，请保存以启用' : '公众号凭证验证成功' }
  }

  async preflight(input: PushWechatDraftInput): Promise<DeliveryCheck> {
    const issues: string[] = []
    const article = this.database.getArticle(input.articleId)
    const layout = this.database.getArticleLayout(input.layoutId)
    const channel = this.database.getWechatPublishChannel()
    if (!article) issues.push('文章不存在')
    if (!layout || layout.articleId !== input.articleId) issues.push('排版稿不属于当前文章')
    if (layout?.platform !== 'wechat') issues.push('请选择微信公众号排版稿')
    // HTML 合规校验：preflight 已覆盖业务前置条件，但排版稿本身是否会被微信
    // 过滤格式（<pre>、position 声明、外链图等）此前无人检查。
    // 放在这里而不是推送时硬拦截，是为了让用户在点「推送」之前就看到问题。
    const title = this.resolveDraftTitle(input, layout?.title)
    if (!title) issues.push('请填写发布标题')
    if (layout?.platform === 'wechat') {
      const violations = validateWechatLayout({ html: layout.html, title })
      const errors = violations.filter((violation) => violation.level === 'error')
      if (errors.length) issues.push(`排版稿有${errors.length} 处格式会被公众号丢弃：${formatViolations(errors)}`)
    }
    if (article && layout && layout.articleVersionId !== article.currentVersionId) issues.push('正文已有新版本，请重新排版')
    if (article) { try { this.database.workflow.assertSaved(article.id) } catch (error) { issues.push(errorMessage(error)) } }
    if (!channel.enabled || !channel.appId || !channel.hasAppSecret) issues.push('请先保存并启用公众号连接')
    if (input.appId && input.appId !== channel.appId) issues.push('目标公众号已变化，请重新确认交付预览')
    if (!input.coverAssetId && !input.thumbMediaId?.trim()) issues.push('请选择封面图片')
    if (input.coverAssetId) {
      const asset = this.database.getVisualAsset(input.coverAssetId)
      const pack = asset ? this.database.listVisualPacks(input.articleId).find(item => item.id === asset.packId) : undefined
      if (!asset || !pack || asset.kind !== 'cover') issues.push('所选封面不属于当前文章，请重新选择')
      else { try { await this.visualAssets.readAssetFile(asset.fileName) } catch { issues.push('封面文件缺失，请重新导入') } }
    }
    let names: string[] = []
    try { names = localAssetNames(layout?.html ?? '') } catch (error) { issues.push(errorMessage(error)) }
    const registeredAssets = new Set(this.database.listVisualAssets().map(asset => asset.fileName))
    for (const name of names) {
      if (!registeredAssets.has(name)) { issues.push(`正文图片“${name}”未登记，请重新插入`); continue }
      try { await this.visualAssets.readAssetFile(name) } catch { issues.push(`正文图片“${name}”缺失`) }
    }
    const remoteImages = [...(layout?.html ?? '').matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(match => match[1])
    if (remoteImages.some(url => !url.startsWith('moliu-asset://') && !/^https?:\/\/mmbiz\.(?:qpic|qlogo)\.cn\//i.test(url))) {
      issues.push('正文含外部图片，请先导入到配图并重新插入，确保公众号可读取')
    }
    return { ready: !issues.length, issues, localImageCount: names.length, title, articleVersionNumber: article?.versionCount ?? 0, appId: channel.appId }
  }

  async pushDraft(input: PushWechatDraftInput): Promise<Publication> {
    if (this.pushing || this.configurationBusy) throw new Error('已有公众号操作进行中，请等待完成')
    this.pushing = true
    try {
      // 推送前渲染级检测：真实浏览器测量溢出/叠字，这类问题发到微信无法修复；只挂在推送时机，预览与复制不受影响
      const target = this.database.getArticleLayout(input.layoutId)
      if (this.renderCheck && target?.platform === 'wechat') {
        const issues = await this.renderCheck(target.html)
        if (issues.length) throw new Error(`渲染级检测未通过（真实浏览器测量）：${issues.map(issue => issue.message).join('；')}。请调整版式后重新排版，或在发布页手动运行渲染检测复核。`)
      }
      const check = await this.preflight(input)
      if (!check.ready) throw new Error(check.issues.join('；'))
      const layout = this.database.getArticleLayout(input.layoutId)!
      const snapshot: PublicationSnapshot = { appId: check.appId, html: layout.html, input: { ...input, appId: check.appId } }
      return await this.deliver(snapshot, check.title, layout.articleVersionId)
    } finally { this.pushing = false }
  }

  async retry(publicationId: string): Promise<Publication> {
    const publication = this.database.getPublication(publicationId)
    if (!publication?.snapshot) throw new Error('发布记录没有完整交付快照，请重新选择文章推送')
    if (publication.status === 'unknown') throw new Error('上次推送结果待确认，请先到公众号草稿箱核对，避免重复推送')
    if (publication.status !== 'failed') throw new Error('只能重试明确失败的交付')
    const check = await this.preflight(publication.snapshot.input)
    if (!check.ready) throw new Error(check.issues.join('；'))
    if (this.pushing || this.configurationBusy) throw new Error('已有公众号操作进行中，请等待完成')
    this.pushing = true
    try { return await this.deliver({ ...publication.snapshot, retryOf: publication.id }, publication.title, publication.articleVersionId) }
    finally { this.pushing = false }
  }

  resolveUnknown(input: { id: string; decision: 'received' | 'not-received' | 'unresolved'; note: string; expectedUpdatedAt: string; remoteId?: string }): Publication {
    if (this.pushing || this.configurationBusy) throw new Error('公众号操作进行中，请完成后再核对结果')
    const record = this.database.getPublication(input.id)
    if (!record || record.status !== 'unknown' || record.updatedAt !== input.expectedUpdatedAt) throw new Error('交付记录已变化，请刷新后核对')
    if (record.externalDraftId) throw new Error('这是发表结果待确认的记录，请先到公众号后台核对；不能按草稿推送结果处理')
    return this.database.atomic(() => {
      this.database.workflow.saveResolution(input.id, { ...input, checkedAt: new Date().toISOString() })
      return this.database.updatePublicationOutcome(input.id, input.decision === 'received' ? 'draft' : input.decision === 'not-received' ? 'failed' : 'unknown', record.thumbMediaId,
        input.decision === 'not-received' ? `人工核对未收到：${input.note}` : input.decision === 'unresolved' ? `仍待确认：${input.note}` : undefined, input.remoteId)
    })
  }

  /**
   * 推送「小绿书」图片消息草稿（article_type=newspic，官方 draft/add 支持）。
   *
   * 与图文草稿的差异：newspic 没有 content 正文，只有 image_info.image_list
   * （≤20 张，首张即封面），且要求**永久 MediaID**——走 add_material 而非
   * uploadimg（uploadimg 只返回图床 URL，不能用于 image_list，两者不可混用）。
   * 不创建 Publication 交付记录：图片消息没有排版稿快照，结果直接以草稿
   * media_id 返回，由调用方提示用户到公众号后台核对。
   */
  async pushNewsPicDraft(input: { title: string; imageAssetIds: string[]; digest?: string }): Promise<{ mediaId: string; count: number }> {
    if (this.pushing || this.configurationBusy) throw new Error('公众号操作进行中，请稍后再推送')
    const imageAssetIds = input.imageAssetIds.slice(0, 20)
    this.assertNewsPicInput(input.title, input.digest, imageAssetIds.length)
    this.pushing = true
    try {
      // 先逐张上传为永久素材（顺序即展示顺序，首张即封面），再建图片消息草稿
      const mediaIds: string[] = []
      for (const assetId of imageAssetIds) {
        const asset = this.database.getVisualAsset(assetId)
        if (!asset) throw new Error('图片不存在或已被删除，请刷新后重试')
        const payload = await this.uploadImageFile(asset.fileName, 'cover')
        if (!payload.media_id) throw new Error('图片上传未返回永久素材标识')
        mediaIds.push(payload.media_id)
      }
      return await this.createNewsPicDraft({ title: input.title, digest: input.digest, mediaIds })
    } finally {
      this.pushing = false
    }
  }

  /**
   * 供卡片组使用的图片消息入口。图片数据已经是本次交付快照的一部分，因此不要求
   * 先注册为文章配图资产。appId 是创建预览时确认的目标公众号，防止切换连接后误投。
   */
  async pushNewsPicImages(input: { title: string; digest?: string; appId: string; images: Array<{ fileName: string; data: Buffer }> }): Promise<{ mediaId: string; count: number }> {
    if (this.pushing || this.configurationBusy) throw new Error('公众号操作进行中，请稍后再推送')
    const images = input.images.slice(0, 20)
    this.assertExpectedAppId(input.appId)
    this.assertNewsPicInput(input.title, input.digest, images.length)
    this.pushing = true
    try {
      const mediaIds: string[] = []
      for (const image of images) {
        const payload = await this.uploadImageBuffer(image.fileName, image.data, 'cover')
        if (!payload.media_id) throw new Error('图片上传未返回永久素材标识')
        mediaIds.push(payload.media_id)
      }
      this.assertExpectedAppId(input.appId)
      return await this.createNewsPicDraft({ title: input.title, digest: input.digest, mediaIds })
    } finally {
      this.pushing = false
    }
  }

  /**
   * 发表（freepublish，PRD 批次 6）：把已推送草稿箱的记录提交发布，成功后回填
   * publishMsgid 与 publishedUrl——这两个字段就绪后 refreshMetrics（阅读统计回填）
   * 与小绿书交付记录两条被阻塞的链路随之打通。
   *
   * 状态机：submit（草稿 media_id → publish_id）→ 轮询 get（0 成功 / 1 推送中 /
   * 2 原创审核中 / 3 失败）。publish_id 存进 resolution JSON（不加表列，零迁移），
   * 轮询窗口内未出结果落 unknown，用户可用「核对发表结果」续查。
   * 发表不可撤回且占用公众号当日次数：HITL 确认在渲染层弹窗完成，本方法只管链路。
   */
  async freepublish(input: { publicationId: string }, pollOptions?: { attempts?: number; pollIntervalMs?: number }): Promise<Publication> {
    const publication = this.database.getPublication(input.publicationId)
    if (!publication) throw new Error('发布记录不存在')
    if (publication.status === 'published') throw new Error('该记录已发表成功')
    if (publication.status !== 'draft' || !publication.externalDraftId) throw new Error('只有已成功推送草稿箱的记录才能发表；请先推送草稿')
    if (this.pushing || this.configurationBusy) throw new Error('已有公众号操作进行中，请稍后再发表')
    this.pushing = true
    let submitted = false
    try {
      const submit = (accessToken: string) => this.request(`/cgi-bin/freepublish/submit?access_token=${encodeURIComponent(accessToken)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ media_id: publication.externalDraftId })
      })
      const token = await this.token()
      this.database.updatePublicationOutcome(publication.id, 'unknown', publication.thumbMediaId, '发表请求即将发出，请到公众号后台核对结果')
      submitted = true
      let payload = await submit(token)
      if (payload.errcode === 40001 || payload.errcode === 42001) payload = await submit(await this.token(true))
      if (payload.errcode) throw new WechatRejectedError(wechatErrorMessage(payload.errcode, payload.errmsg))
      const publishId = payload.publish_id
      if (!publishId) throw new Error('公众号未返回发表任务标识，请稍后到公众号后台核对结果')
      return await this.pollFreepublish(publication.id, publishId, pollOptions)
    } catch (error) {
      // 窗口未出结果时记录已由 pollFreepublish 落 unknown（可续查），此处不得覆盖为 failed
      if (!(error instanceof PublishPendingError)) {
        const current = this.database.getPublication(publication.id)
        const confirmedFailure = error instanceof WechatRejectedError && !current?.resolution?.publishTask
        this.database.updatePublicationOutcome(publication.id, !submitted || confirmedFailure ? 'draft' : 'unknown', publication.thumbMediaId, errorMessage(error))
      }
      throw error
    } finally {
      this.pushing = false
    }
  }

  /** 续查已提交的发表任务（unknown 记录的「核对发表结果」入口） */
  async checkFreepublish(input: { publicationId: string }, pollOptions?: { attempts?: number; pollIntervalMs?: number }): Promise<Publication> {
    const publication = this.database.getPublication(input.publicationId)
    if (!publication) throw new Error('发布记录不存在')
    const resolution = this.database.workflow.getResolution(publication.id)
    const publishId = resolution?.publishTask?.publishId
    if (!publishId) throw new Error('该记录没有进行中的发表任务（缺少 publish_id），请重新从草稿记录发起发表')
    if (this.pushing || this.configurationBusy) throw new Error('已有公众号操作进行中，请稍后再核对')
    this.pushing = true
    try { return await this.pollFreepublish(publication.id, publishId, pollOptions) }
    finally { this.pushing = false }
  }

  /** 轮询发表状态：0 成功回填 msgid/URL；3 失败落错误；窗口内未出结果落 unknown（可续查）。轮询节奏可注入（测试用） */
  private async pollFreepublish(publicationId: string, publishId: string, options?: { attempts?: number; pollIntervalMs?: number }): Promise<Publication> {
    this.database.workflow.saveResolution(publicationId, { publishTask: { publishId, checkedAt: new Date().toISOString() } })
    const poll = (accessToken: string) => this.request(`/cgi-bin/freepublish/get?access_token=${encodeURIComponent(accessToken)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ publish_id: publishId })
    })
    const attempts = options?.attempts ?? 10
    const pollIntervalMs = options?.pollIntervalMs ?? 2000
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
      let payload
      try {
        payload = await poll(await this.token())
        if (payload.errcode === 40001 || payload.errcode === 42001) payload = await poll(await this.token(true))
        if (payload.errcode) throw new WechatRejectedError(wechatErrorMessage(payload.errcode, payload.errmsg))
      } catch (error) {
        // 轮询中的网络/拒绝错误不覆盖记录：保持 unknown 可续查，错误信息带给调用方
        if (attempt === attempts - 1) {
          this.database.updatePublicationOutcome(publicationId, 'unknown', this.database.getPublication(publicationId)?.thumbMediaId ?? '', `核对发表状态失败，可稍后重试：${errorMessage(error)}`)
          throw error
        }
        continue
      }
      const publishStatus = Number(payload.publish_status ?? -1)
      if (publishStatus === 0) {
        const article = Array.isArray(payload.article_detail?.item) ? payload.article_detail.item[0] : undefined
        const msgid = String(payload.article_id ?? publishId)
        const url = article?.article_url ?? payload.url ?? undefined
        return this.database.setPublicationPublished(publicationId, msgid, url)
      }
      if (publishStatus === 3) {
        const failIdx = Number(payload.fail_idx ?? 0)
        const message = `公众号发表失败（第 ${failIdx || 1} 篇未通过），原因见公众号后台通知；可修改后重新推送草稿`
        this.database.updatePublicationOutcome(publicationId, 'failed', this.database.getPublication(publicationId)?.thumbMediaId ?? '', message)
        throw new PublishPendingError(message)
      }
      // 1=推送中 2=原创审核中：窗口内继续等待
    }
    this.database.updatePublicationOutcome(publicationId, 'unknown', this.database.getPublication(publicationId)?.thumbMediaId ?? '', '发表提交成功但窗口内未出结果（推送/审核中），可稍后点「核对发表结果」')
    throw new PublishPendingError('发表仍在公众号侧处理（推送或审核中），已登记任务；稍后可用「核对发表结果」续查')
  }

  async prepareClipboard(layoutId: string, mode: 'wechat' | 'placeholders'): Promise<{ html: string; text: string; imageCount: number }> {
    if (this.configurationBusy || this.pushing) throw new Error('公众号操作进行中，请稍后复制')
    const layout = this.database.getArticleLayout(layoutId)
    const article = layout && this.database.getArticle(layout.articleId)
    if (!layout || !article) throw new Error('排版稿或文章不存在')
    this.database.workflow.assertSaved(article.id)
    if (layout.articleVersionId !== article.currentVersionId) throw new Error('正文已有新版本，请重新排版后复制')
    const names = localAssetNames(layout.html)
    if (mode === 'placeholders') {
      let count = 0
      const html = layout.html.replace(/<img\b[^>]*>/gi, () => `<p>【图片 ${++count}：请在公众号编辑器手动插入】</p>`)
      return { html, text: html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), imageCount: count }
    }
    if (layout.platform !== 'wechat') throw new Error('请选择微信公众号排版稿')
    const violations = validateWechatLayout({ html: layout.html, title: layout.title }).filter(item => item.level === 'error')
    if (violations.length) throw new Error(formatViolations(violations))
    this.uploading++
    try {
      const appId = this.database.getWechatPublishChannel().appId
      const html = await this.prepareInlineImages(layout.html, appId)
      if (html.includes('moliu-asset:')) throw new Error('仍有本地图片地址，已停止复制')
      // 复制走粘贴通道：data-URI（内嵌图）公众号编辑器粘贴时会自动转存图床，可以放行；
      // 真正的外部 http 链接才会因 Referer 防盗链/过滤而丢图
      if ([...html.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].some(match => {
        const src = match[1]
        if (/^data:image\//i.test(src)) return false
        return !/^https?:\/\/mmbiz\.(?:qpic|qlogo)\.cn\//i.test(src)
      })) throw new Error('含外部图片（非微信图床链接），请先在配图工作台导入，或选择「复制正文，手动插图」')
      if (this.database.getArticle(article.id)?.currentVersionId !== layout.articleVersionId) throw new Error('上传期间正文已变化，请重新排版')
      this.database.workflow.assertSaved(article.id)
      return { html, text: layout.plainText, imageCount: names.length }
    } finally { this.uploading-- }
  }

  private async deliver(snapshot: PublicationSnapshot, title: string, versionId: string): Promise<Publication> {
    let thumbMediaId = snapshot.input.thumbMediaId?.trim() ?? ''
    let draftRequestSent = false
    const base = { articleId: snapshot.input.articleId, articleVersionId: versionId, layoutId: snapshot.input.layoutId, channelId: 'wechat-official' as const, title, snapshot }
    const record = this.database.createPublication({ ...base, thumbMediaId, status: 'failed', errorMessage: '交付准备未完成，可以重试' })
    try {
      if (snapshot.input.coverAssetId) thumbMediaId = (await this.uploadAsset(snapshot.input.coverAssetId)).wechatMediaId!
      const html = await this.prepareInlineImages(snapshot.html, snapshot.appId)
      if (html.includes('moliu-asset:')) throw new Error('正文仍有未处理的本地图片')
      // 草稿 API 通道：data-URI 图不会被微信服务端转存，发出去图片会静默消失，
      // 必须明确拒绝并把出路告诉用户（复制通道可放行，见 prepareClipboard）
      if (/<img\b[^>]*\bsrc=["']data:image\//i.test(html)) throw new Error('正文含内嵌（base64）图片，草稿接口会静默丢弃它们。请改用「复制图文」通道，或先在配图工作台导入为素材')
      const check = await this.preflight(snapshot.input)
      if (!check.ready) throw new Error(check.issues.join('；'))
      const token = await this.token()
      const push = (accessToken: string) => this.request(`/cgi-bin/draft/add?access_token=${encodeURIComponent(accessToken)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ articles: [{ title, author: snapshot.input.author?.trim() || undefined, digest: snapshot.input.digest?.trim() || undefined,
          content: html, content_source_url: snapshot.input.contentSourceUrl?.trim() || undefined, thumb_media_id: thumbMediaId, show_cover_pic: 1, need_open_comment: 0, only_fans_can_comment: 0 }] })
      })
      this.database.updatePublicationOutcome(record.id, 'unknown', thumbMediaId, '请求已发起，请核对公众号草稿箱后确认结果')
      draftRequestSent = true
      let payload = await push(token)
      if (payload.errcode === 40001 || payload.errcode === 42001) {
        this.tokenCache = null
        draftRequestSent = false
        const refreshed = await this.token(true)
        draftRequestSent = true
        payload = await push(refreshed)
      }
      if (payload.errcode) throw new WechatRejectedError(wechatErrorMessage(payload.errcode, payload.errmsg))
      if (!payload.media_id) throw new Error('公众号未返回草稿标识，请到草稿箱核对结果')
      return this.database.updatePublicationOutcome(record.id, 'draft', thumbMediaId, undefined, payload.media_id)
    } catch (error) {
      const unknown = draftRequestSent && !(error instanceof WechatRejectedError)
      return this.database.updatePublicationOutcome(record.id, unknown ? 'unknown' : 'failed', thumbMediaId, unknown ? `推送结果待确认，请到公众号草稿箱核对：${errorMessage(error)}` : errorMessage(error))
    }
  }

  private async prepareInlineImages(html: string, appId: string): Promise<string> {
    const replacements = new Map<string, string>()
    const widths = new Map<string, number>()
    const assets = new Map(this.database.listVisualAssets().map(asset => [asset.fileName, asset]))
    for (const name of localAssetNames(html)) {
      const asset = assets.get(name)
      if (!asset) throw new Error(`正文图片“${name}”未登记，请重新导入`)
      const bytes=await this.visualAssets.readAssetFile(name)
      const hash=createHash('sha256').update(bytes).digest('hex')
      let url = this.database.getWechatBodyImageUrlByHash(appId,hash)
      if (!url) {
        const payload = await this.uploadImageFile(name, 'inline')
        if (!payload.url || !/^https?:\/\/mmbiz\.(?:qpic|qlogo)\.cn\/[^\s"'<>]*$/i.test(payload.url)) throw new Error('正文图片上传未返回有效地址')
        url = payload.url
        this.database.workflow.saveUpload(asset.id, appId, 'inline', url)
      }
      this.database.saveWechatBodyImageUrl(appId,name,hash,url)
      replacements.set(name, url)
      // 同一次读取顺手解析原始像素宽，供 data-w 标注（解析失败不阻塞）
      const size = imageDimensionsFromBuffer(bytes)
      if (size?.width) widths.set(name, size.width)
    }
    // 逐个 img 标签替换本地地址并补 data-w。不走 replaceLocalAssets：
    // 它只能替换 src 值本身，而 data-w 需要写在标签属性上，必须拿到完整标签。
    // 非 moliu-asset 的 img（微信图床/占位符）原样保留，由后续检查兜底。
    return html.replace(/<img\b[^>]*>/gi, (tag) => {
      const raw = tag.match(/\bsrc=["']moliu-asset:\/\/assets\/([^"']+)["']/i)?.[1]
      if (!raw) return tag
      const name = localAssetName(raw)
      const url = replacements.get(name)
      if (!url) throw new Error(`图片“${name}”未完成交付处理`)
      const width = widths.get(name)
      const dataW = width ? ` data-w="${width}"` : ''
      return tag.replace(/\bsrc=["'][^"']*["']/i, `src="${url}"`).replace(/^<img/i, `<img${dataW}`)
    })
  }

  async uploadAsset(assetId: string): Promise<VisualAsset> {
    if (this.configurationBusy) throw new Error('正在保存公众号连接，请稍后上传')
    this.uploading += 1
    try { return await this.uploadAssetInternal(assetId) } finally { this.uploading -= 1 }
  }

  private async uploadAssetInternal(assetId: string): Promise<VisualAsset> {
    const asset = this.database.getVisualAsset(assetId)
    if (!asset) throw new Error('图片资产不存在')
    const appId = this.database.getWechatPublishChannel().appId
    const cached = this.database.workflow.getUpload(assetId, appId, 'cover')
    if (cached) return { ...asset, wechatMediaId: cached }
    const payload = await this.uploadImageFile(asset.fileName, 'cover')
    if (!payload.media_id) throw new Error('封面上传没有返回素材标识')
    this.database.workflow.saveUpload(assetId, appId, 'cover', payload.media_id)
    return this.database.setVisualAssetWechatMedia(assetId, payload.media_id)
  }

  private async uploadImageFile(fileName: string, kind: 'cover' | 'inline'): Promise<WechatResponse> {
    const buffer = await this.visualAssets.readAssetFile(fileName)
    return this.uploadImageBuffer(fileName, buffer, kind)
  }

  private async uploadImageBuffer(fileName: string, buffer: Buffer, kind: 'cover' | 'inline'): Promise<WechatResponse> {
    const mime = MIME_BY_EXT[extname(fileName).toLowerCase()]
    if (!mime) throw new Error('公众号图片需为 PNG 或 JPG，请转换后重新导入')
    const upload = async (token: string): Promise<WechatResponse> => {
      const form = new FormData()
      form.append('media', new Blob([new Uint8Array(buffer)], { type: mime }), basename(fileName))
      return this.request(`${kind === 'cover' ? '/cgi-bin/material/add_material' : '/cgi-bin/media/uploadimg'}?access_token=${encodeURIComponent(token)}${kind === 'cover' ? '&type=image' : ''}`, { method: 'POST', body: form })
    }
    let payload = await upload(await this.token())
    if (payload.errcode === 40001 || payload.errcode === 42001) { this.tokenCache = null; payload = await upload(await this.token(true)) }
    if (payload.errcode) throw new WechatRejectedError(wechatErrorMessage(payload.errcode, payload.errmsg))
    return payload
  }

  private resolveDraftTitle(input: PushWechatDraftInput, fallback?: string): string {
    return input.publishTitle?.trim() || fallback?.trim() || ''
  }

  private assertExpectedAppId(appId: string): void {
    const channel = this.database.getWechatPublishChannel()
    if (!channel.enabled || !channel.appId.trim()) throw new Error('公众号连接未启用')
    if (channel.appId !== appId.trim()) throw new Error('目标公众号已变化，请重新确认交付预览')
  }

  private assertNewsPicInput(title: string, digest: string | undefined, imageCount: number): void {
    if (!title.trim()) throw new Error('小绿书草稿需要标题')
    if (title.trim().length > 32) throw new Error('小绿书标题不能超过 32 字')
    if (digest?.trim().length && digest.trim().length > 120) throw new Error('小绿书摘要不能超过 120 字')
    if (!imageCount) throw new Error('请至少选择 1 张图片')
  }

  private async createNewsPicDraft(input: { title: string; digest?: string; mediaIds: string[] }): Promise<{ mediaId: string; count: number }> {
    this.assertNewsPicInput(input.title, input.digest, input.mediaIds.length)
    const push = (accessToken: string): Promise<WechatResponse> => this.request(
      `/cgi-bin/draft/add?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ articles: buildNewsPicDraftArticles(input) })
      }
    )
    let requestSent = false
    try {
      const token = await this.token()
      requestSent = true
      let payload = await push(token)
      if (payload.errcode === 40001 || payload.errcode === 42001) {
        this.tokenCache = null
        requestSent = false
        const refreshed = await this.token(true)
        requestSent = true
        payload = await push(refreshed)
      }
      if (payload.errcode) throw new WechatRejectedError(wechatErrorMessage(payload.errcode, payload.errmsg))
      if (!payload.media_id) throw new WechatNewsPicUnknownError('小绿书请求已提交但未返回草稿标识，请到公众号后台核对后再重试')
      return { mediaId: payload.media_id, count: input.mediaIds.length }
    } catch (error) {
      if (requestSent && !(error instanceof WechatRejectedError) && !(error instanceof WechatNewsPicUnknownError)) {
        throw new WechatNewsPicUnknownError(`小绿书请求结果待确认，请到公众号后台核对：${errorMessage(error)}`)
      }
      throw error
    }
  }

  /**
   * H1 阅读数据回填脚手架：从 datacube/getarticletotal 拉取发表态文章的阅读/分享数据，
   * 写入发布记录复盘的 metrics（只动 metrics，不覆盖用户手填的目标/结果/经验）。
   * 已知限制：当前发布链路只推送草稿箱（draft/add），草稿 media_id 不是发表态 msgid，
   * 无法作为统计键；因此没有 publishMsgid 时给出明确错误，而不是静默返回空数据。
   * 「发表」（freepublish）能力上线后自动回填 publishMsgid 即可打通全链路。
   */
  async refreshMetrics(publicationId: string): Promise<Publication> {
    const publication = this.database.getPublication(publicationId)
    if (!publication) throw new Error('发布记录不存在')
    const msgid = publication.publishMsgid
    if (!msgid) throw new Error('尚未登记发表态消息 ID（msgid）：当前发布链路只到草稿箱，草稿 media_id 不能用于数据统计。待「发表」能力上线后自动回填。')
    const token = await this.token()
    const day = 24 * 60 * 60 * 1000
    const fmt = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10)
    // 阅读统计隔天出数：取截至昨天、近 3 天窗口
    const payload = await this.request(`/datacube/getarticletotal?access_token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ begin_date: fmt(Date.now() - 3 * day), end_date: fmt(Date.now() - day) })
    })
    const rows = (payload.list ?? []).filter(item => String(item.msgid) === msgid)
    if (!rows.length) throw new Error('统计接口暂未返回该文章的数据（发布后隔天才有统计，请稍后再试）')
    const latest = rows[rows.length - 1]!
    const numeric = (value: unknown): number | undefined => {
      const parsed = typeof value === 'number' ? value : Number(value)
      return Number.isFinite(parsed) ? parsed : undefined
    }
    return this.database.updatePublicationMetrics(publicationId, {
      reads: numeric(latest.int_page_read_count),
      shares: numeric(latest.int_page_share_count),
      cutoff: typeof latest.date === 'string' ? latest.date : undefined
    })
  }

  private async token(force = false): Promise<string> {
    const channel = this.database.getWechatPublishChannel()
    if (!channel.enabled || !channel.appId.trim()) throw new Error('公众号连接未启用')
    if (!force && this.tokenCache?.appId === channel.appId && this.tokenCache.configVersion === channel.updatedAt && Date.now() < this.tokenCache.expiresAt) return this.tokenCache.token
    const payload = await this.fetchToken(channel.appId, this.keyStore.readWechatPublishSecret())
    this.tokenCache = { appId: channel.appId, configVersion: channel.updatedAt, token: payload.access_token!, expiresAt: Date.now() + Math.max(30, (payload.expires_in ?? 7200) - 300) * 1000 }
    return payload.access_token!
  }

  private async fetchToken(appId: string, secret: string): Promise<WechatResponse> {
    if (!appId || !secret) throw new Error('请填写 AppID 和 AppSecret')
    const payload = await this.request(`/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(appId)}&secret=${encodeURIComponent(secret)}`)
    if (payload.errcode || !payload.access_token) throw new WechatRejectedError(wechatErrorMessage(payload.errcode, payload.errmsg))
    return payload
  }

  private async request(path: string, init?: RequestInit): Promise<WechatResponse> {
    let response: Response
    try { response = await fetch(`${this.apiBase}${path}`, { ...init, signal: AbortSignal.timeout(45_000) }) }
    catch { throw new Error('公众号请求超时或网络中断') }
    if (!response.ok) throw new Error(`公众号接口暂时不可用（HTTP ${response.status}）`)
    try { return await response.json() as WechatResponse }
    catch { throw new Error('公众号接口返回了无法识别的响应') }
  }
}

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : '公众号请求失败' }
function wechatErrorMessage(code?: number, message?: string): string {
  const hints: Record<number, string> = { 40001: '凭证无效，请核对后重试', 40125: 'AppSecret 无效，请重新填写', 40164: '请在公众号后台将当前公网 IP 加入白名单', 42001: '凭证已过期，请重新验证', 45009: '接口调用次数超限，请稍后再试', 48001: '当前账号未经认证（或接口未授权），没有「发表」权限；可继续推送草稿并在公众号后台手动发表', 53401: '封面尺寸或大小不符合要求', 53404: '封面过大，请压缩后重试' }
  return `${code !== undefined ? hints[code] ?? message ?? '公众号请求被拒绝' : message ?? '公众号未返回有效凭证'}${code !== undefined ? `（错误码 ${code}）` : ''}`
}
