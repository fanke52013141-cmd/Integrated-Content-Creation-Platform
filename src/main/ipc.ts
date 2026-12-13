import { registerVisualStudioIpc } from './ipc-visual-studio.js'
import { buildMaterialContext, contextBudget } from './services/material-context.js'
import { app, clipboard, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { exportDiagnostics, readDiagnostics, recordDiagnostic } from './diagnostics.js'
import { z } from 'zod'
import { toFriendlyIpcError } from './ipc-errors.js'
import { PROVIDER_PRESETS } from './gateway/presets.js'
import { dreaminaLogin, dreaminaStatus } from './gateway/dreamina-cli.js'
import { listArticleGenres, listLayoutThemes } from './services/layout-themes.js'
import { renderLayoutMarkdown } from './services/article-layout-service.js'
import { checkLayoutRendering } from './services/layout-render-check.js'
import { validateWechatLayout } from './services/layout-validator.js'
import { DEFAULT_LAYOUT_SECTION_ORDER } from '../shared/layout-config.js'
import { WECHAT_LAYOUT_SAMPLE_OPTIONS } from '../shared/wechat-layout-samples.js'
import {
  cancelAllGenerations,
  type GenerationDomain
} from './services/generation-registry.js'
import type { AppContainer } from './composition-root.js'
import { coordinateBackupRestore } from './services/restore-coordinator.js'
import { registerPublishingIpc } from './ipc-publishing.js'
import { registerPublishCardsIpc } from './ipc-publish-cards.js'
import { registerImportsIpc } from './ipc-imports.js'
import { registerSettingsIpc } from './ipc-settings.js'
import { getBuiltinPromptProtocol } from './gateway/prompt-registry.js'
import { resolveExternalUrl, validateAccountFields, validateTopicSchema } from '../shared/domain.js'
import type {
  AddAccountMemoryInput,
  AddAccountPlatformInput,
  AddAccountRedlineInput,
  SaveAccountStyleSampleInput,
  AddHotFavoriteInput,
  FilterHotspotsInput,
  GenerateAccountInput,
  RestoreVersionInput,
  SaveAccountInput,
  SaveHotSourcePreferencesInput,
  SaveTopicInput,
  SaveProviderInput,
  ProviderDraftTestInput,
  GenerateTopicsInput,
  RetryTopicInput,
  AddSearchMaterialInput,
  MaterialSearchInput,
  SaveManualMaterialInput,
  GenerateFrameworksInput,
  RetryFrameworkInput,
  SaveFrameworkInput,
  SaveFrameworkTemplateInput,
  GenerateArticlesInput,
  ReviseArticleInput,
  ReviseSelectionInput,
  GenerateTitlesDigestInput,
  SaveArticleInput,
  RestoreArticleVersionInput,
  RenameArticleVersionInput,
  LayoutPresetPackage,
  SaveReviewRoleInput, StartReviewInput, UpdateReviewProblemInput, AddManualReviewProblemInput,
  TopicSchemaField,
  UpdateHotFavoriteTagsInput
} from '../shared/contracts.js'

/** 流事件统一出口：渲染进程销毁后不再发送，避免 "Object has been destroyed" */
function sendToStream(event: IpcMainInvokeEvent, channel: string, payload: unknown): void {
  if (!event.sender.isDestroyed()) event.sender.send(channel, payload)
}

/** 生成任务统一执行壳在 registerIpc 内定义，便于把结果写入任务台账 */

/** 供应商 ID 允许非 UUID（如历史/预设 ID `wx-cloud-ai`、`doubao-search`） */
const providerIdSchema = z.string().trim().min(1).max(120)

const retryTopicsSchema = z.object({
  providerId: providerIdSchema,
  model: z.string().trim().min(1).max(160),
  accountId: z.string().uuid().optional(),
  seedKeyword: z.string().trim().min(1).max(4_000),
  relatedHotFavoriteIds: z.array(z.string().uuid()).max(30)
})

const retryFrameworksSchema = z.object({
  topicId: z.string().uuid().optional(), accountId: z.string().uuid().optional(),
  materialIds: z.array(z.string().uuid()).max(30), templateId: z.string().min(1).max(100),
  manualTopic: z.string().trim().max(2_000).optional(), providerId: providerIdSchema,
  model: z.string().trim().min(1).max(160), research: z.boolean().optional(),
  useSkill: z.boolean().optional()
})

const providerSchema = z.object({
  id: z.string().optional(),
  displayName: z.string().trim().min(1).max(80),
  protocol: z.literal('openai-compatible'),
  accessMode: z.enum(['api', 'dreamina-cli']).optional(),
  baseUrl: z.string().trim().max(500),
  defaultModel: z.string().trim().min(1).max(160),
  enabled: z.boolean(),
  isRelay: z.boolean(),
  capabilities: z.object({
    chat: z.boolean(),
    jsonMode: z.boolean(),
    streaming: z.boolean(),
    vision: z.boolean(),
    image: z.boolean()
  }),
  models: z.array(z.object({
    id: z.string().optional(),
    modelId: z.string().trim().min(1).max(160),
    displayName: z.string().trim().min(1).max(120),
    kind: z.enum(['text', 'image', 'search']).optional(),
    contextLimit: z.number().int().positive().optional(),
    outputLimit: z.number().int().positive().optional(),
    reasoningVariants: z.array(z.string().trim().min(1).max(40)),
    params: z.record(z.string(), z.unknown()).optional(),
    pricePerImage: z.number().positive().max(100).optional(),
    isDefault: z.boolean(),
    enabled: z.boolean()
  })).min(1),
  apiKey: z.string().trim().optional()
  , expectedUpdatedAt: z.string().optional()
}).superRefine((input, context) => {
  const enabledModels = input.models.filter((model) => model.enabled)
  if (!enabledModels.length) {
    context.addIssue({ code: 'custom', message: '至少需要启用一个模型', path: ['models'] })
  }
  // 文本、生图、搜索模型各设一个默认：只对「该类型存在启用模型」的类型校验
  for (const kind of ['text', 'image', 'search'] as const) {
    const ofKind = enabledModels.filter((model) => (model.kind ?? 'text') === kind)
    if (ofKind.length && ofKind.filter((model) => model.isDefault).length !== 1) {
      const label = kind === 'text' ? '文本' : kind === 'image' ? '生图' : '搜索'
      context.addIssue({ code: 'custom', message: `${label}模型必须且只能设置一个默认`, path: ['models'] })
    }
  }
  // CLI 型供应商没有接口地址与密钥；api 型必须给有效 URL
  if ((input.accessMode ?? 'api') === 'api' && !/^https?:\/\//i.test(input.baseUrl)) {
    context.addIssue({ code: 'custom', message: '接口地址必须是有效的网址', path: ['baseUrl'] })
  }
  const modelIds = input.models.map((model) => model.modelId)
  if (new Set(modelIds).size !== modelIds.length) {
    context.addIssue({ code: 'custom', message: '同一连接内的模型 ID 不能重复', path: ['models'] })
  }
  input.models.forEach((model, index) => {
    if (model.params && JSON.stringify(model.params).length > 4_000) {
      context.addIssue({ code: 'custom', message: '请求参数过长（上限 4000 字符）', path: ['models', index, 'params'] })
    }
  })
})

const layoutStyleConfigSchema = z.object({
  bodyFontSize: z.number().min(13).max(20).optional(),
  bodyLineHeight: z.number().min(1.4).max(2.2).optional(),
  paragraphSpacing: z.number().int().min(8).max(32).optional(),
  paragraphFirstLineIndent: z.boolean().optional(),
  bodyFontFamily: z.enum(['system', 'serif']).optional(),
  heading2FontSize: z.number().int().min(16).max(26).optional(),
  heading3FontSize: z.number().int().min(14).max(22).optional(),
  heading2Variant: z.enum(['accent-bar', 'underline', 'filled']).optional(),
  quoteVariant: z.enum(['bar', 'card', 'plain']).optional(),
  imageRadius: z.number().int().min(0).max(24).optional(),
  imageCaptionFontSize: z.number().int().min(10).max(16).optional(),
  accentColor: z.string().regex(/^#[\da-fA-F]{6}$/).optional(),
  textColor: z.string().regex(/^#[\da-fA-F]{6}$/).optional(),
  showTitleInBody: z.boolean().optional(),
  brandHeaderText: z.string().max(1200).optional(),
  brandFooterText: z.string().max(1200).optional(),
  sectionOrder: z.array(z.enum(DEFAULT_LAYOUT_SECTION_ORDER)).length(DEFAULT_LAYOUT_SECTION_ORDER.length)
    .refine(order => new Set(order).size === order.length, '版式区块顺序不能包含重复项').optional(),
  calloutVariant: z.enum(['tag', 'outline', 'tinted']).optional()
}).strict()

const layoutPresetPackageSchema = z.object({
  format: z.literal('moliu-layout-preset'),
  schemaVersion: z.literal(1),
  exportedAt: z.string().datetime(),
  themeId: z.string().trim().min(1).max(60),
  styleConfig: layoutStyleConfigSchema,
  customCss: z.string().max(20_000).optional()
}).strict()

/** AI 排版方案的入参校验：结构来自渲染层编辑后的 plan，锚点字段按约定收紧 */
const layoutPlanSchema = z.object({
  insertions: z.array(z.object({
    assetFileName: z.string().trim().min(1).max(200),
    anchor: z.enum(['leading', 'after-paragraph', 'before-ending']),
    paragraph: z.number().int().min(1).max(2000).optional(),
    note: z.string().max(300),
    alt: z.string().max(300)
  })).max(20),
  recommendedThemeId: z.string().trim().min(1).max(60).optional(),
  recommendedReason: z.string().max(300).optional(),
  coverAssetFileName: z.string().trim().min(1).max(200).optional(),
  leadIn: z.string().max(300).optional(),
  closing: z.string().max(300).optional(),
  annotations: z.object({
    articleVersionId: z.string().uuid(),
    items: z.array(z.object({ startLine: z.number().int().nonnegative(), kind: z.enum(['lead', 'key', 'ok']) })).max(50)
  }).optional()
}).strict()

const hotItemSchema = z.object({
  id: z.string().trim().min(1).max(300),
  title: z.string().trim().min(1).max(2_000),
  desc: z.string().max(20_000),
  pic: z.string().url().optional(),
  url: z.union([z.string().url(), z.literal('')]),
  source: z.string().trim().min(1).max(100),
  sourceTitle: z.string().trim().min(1).max(200),
  subtitle: z.string().max(200),
  updateTime: z.string().min(1).max(100),
  hotValue: z.string().max(100).optional(),
  rank: z.number().int().positive(),
  rawJson: z.string().max(200_000)
})

// 迁移 v4 后标签为用户自定义（hot_labels 白名单），这里只做形态校验，白名单在数据库层收紧
const favoriteTagsSchema = z.array(z.string().trim().min(1).max(10)).max(10)

export function registerIpc(container: AppContainer): void {
  // 全部服务实例由组合根创建（Req 6.1）；IPC 层只注册通道，不再自行创建服务
  const { database, keyStore, gateway, modelRoutes, operationGate, taskRunner, dataPath } = container
  const diagnosticOperation = z.uuid().optional()
  ipcMain.handle('diagnostics:read', (_event, raw: unknown) => readDiagnostics(app.getVersion(), diagnosticOperation.parse(raw)))
  ipcMain.handle('diagnostics:export', (_event, raw: unknown) => exportDiagnostics(app.getVersion(), diagnosticOperation.parse(raw)))
  ipcMain.handle('diagnostics:renderer-error', () => {
    const operation = randomUUID()
    recordDiagnostic({ operation, phase: 'renderer', outcome: 'failed', code: 'PROCESS_ERROR' })
    return operation
  })

  function handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown
  ): void {
    // 数据库和图片必须作为同一份快照备份，备份期间阻止并发修改；
    // 恢复（app:backup-restore）走 coordinateBackupRestore 独占门闩（Req 14.2, 14.3）。
    ipcMain.handle(channel, (event, ...args) => operationGate.run(async () => {
      try {
        return await listener(event, ...args)
      } catch (error) {
        throw toFriendlyIpcError(error)
      }
    }, ['app:backup-create', 'app:backup-export-portable', 'app:backup-select-portable'].includes(channel), channel))
  }
  const {
    accountGenerator,
    hotspotFilter,
    hotspotService,
    topicGenerator,
    materialSearchService,
    frameworkGenerator,
    articleGenerator,
    reviewService,
    articleLayoutService,
    layoutPlanService,
    wechatPublishService,
    weiboLoginService,
    visualAssets,
    fileMaterials,
    workspace,
    titleDigestService,
    urlMaterials,
    contentImport,
    visualStudio,
    visualStudioQueue
  } = container.services

  /**
   * 生成任务统一执行壳：模块内互斥 + 生命周期广播 + 任务台账落库。
   * 台账让任务中心能看到跨页面的历史结果；批量的部分失败如实记 partial，不伪装成全部成功。
   */
  async function runGeneration<T>(
    _event: IpcMainInvokeEvent,
    domain: GenerationDomain,
    task: (signal: AbortSignal) => Promise<T>,
    spec?: { lockKey?: string; label?: string }
  ): Promise<T> {
    // 加锁、任务台账、事件广播、取消与结果归类统一由 Task_Runner 负责（Req 6.5）；
    // 界面任务仍按模块互斥（锁键缺省为 domain），与原有行为一致
    return taskRunner.run({ domain, origin: 'ui', ...spec }, (signal) => task(signal))
  }

  handle('app:bootstrap', () => {
    const accounts = database.listAccounts()
    return {
      providers: database.listProviders(),
      searchService: database.getSearchService(),
      accounts,
      currentAccountId: accounts.find((account) => account.isCurrent)?.id
    }
  })
  handle('app:data-path', () => dataPath)
  handle('app:open-external', async (_event, rawUrl: string) => {
    // 危险协议直接返回 false，由页面给出统一提示；不抛错，避免渲染层出现未处理的 rejection
    const url = resolveExternalUrl(rawUrl)
    if (!url) return false
    await shell.openExternal(url.toString())
    return true
  })
  handle('app:export-article', (_event, raw: { articleId: string; format: 'markdown' | 'html'; targetDir?: string }) => {
    const input = z.object({
      articleId: z.string().uuid(),
      format: z.enum(['markdown', 'html']),
      targetDir: z.string().min(1).max(1_000).optional()
    }).parse(raw)
    return workspace.exportArticle(input)
  })
  handle('app:export-layout', (_event, raw: { layoutId: string; targetDir?: string }) => {
    const input = z.object({ layoutId: z.string().uuid(), targetDir: z.string().min(1).max(1_000).optional() }).parse(raw)
    return workspace.exportLayout(input)
  })
  handle('app:export-layout-image', (_event, raw: { layoutId: string; targetDir?: string }) => {
    const input = z.object({ layoutId: z.string().uuid(), targetDir: z.string().min(1).max(1_000).optional() }).parse(raw)
    return workspace.exportLayoutLongImage(input)
  })
  handle('app:export-layout-preset', (_event, raw: unknown) => {
    const input = z.object({ themeId: z.string().trim().min(1).max(60), styleConfig: layoutStyleConfigSchema, customCss: z.string().max(20_000).optional() }).strict().parse(raw)
    if (!listLayoutThemes().some((theme) => theme.id === input.themeId)) throw new Error('版式包只能导出内置主题')
    const bundle: LayoutPresetPackage = { format: 'moliu-layout-preset', schemaVersion: 1, exportedAt: new Date().toISOString(), ...input }
    return workspace.exportLayoutPreset(bundle)
  })
  handle('app:import-layout-preset', async () => {
    const raw = await workspace.importLayoutPreset()
    if (raw === null) return null
    const bundle = layoutPresetPackageSchema.parse(raw)
    if (!listLayoutThemes().some((theme) => theme.id === bundle.themeId)) throw new Error('版式包中的主题不存在或当前版本不支持')
    return bundle
  })
  handle('app:backup-create', (_event, raw?: { targetDir?: string }) => {
    const input = z.object({ targetDir: z.string().min(1).max(1_000).optional() }).optional().parse(raw)
    return workspace.createBackup(input)
  })
  ipcMain.handle('app:backup-restore', async (_event, raw: { bundleDir: string; confirmed?: boolean }) => {
    try {
      const input = z.object({ bundleDir: z.string().min(1).max(1_000), confirmed: z.boolean().optional() }).parse(raw)
      return await coordinateBackupRestore(input, {
        operationGate,
        hasActiveWork: () => container.hasActiveWork(),
        cancelAllWork: () => { cancelAllGenerations() },
        waitForIdle: () => taskRunner.waitForIdle(),
        restoreBackup: (params) => workspace.restoreBackup(params)
      })
    } catch (error) {
      throw toFriendlyIpcError(error)
    }
  })
  handle('app:backup-list', () => workspace.listBackupBundles())
  handle('app:backup-inspect', (_event, raw: unknown) => workspace.inspectBackup(z.object({ bundleDir: z.string().min(1).max(4096) }).parse(raw)))
  handle('app:backup-export-portable', () => workspace.exportPortableBackup())
  handle('app:backup-select-portable', () => workspace.selectPortableBackup())
  handle('app:usage-ledger', (_event, rawDays?: unknown) => {
    const days = typeof rawDays === 'number' && Number.isFinite(rawDays) ? rawDays : 30
    return database.getUsageLedger(days)
  })

  registerVisualStudioIpc(database, visualAssets, visualStudio, visualStudioQueue)

  // ===== 生成任务：互斥、取消与历史台账 =====
  handle('generation:cancel', (_event, domain: string) => ({ cancelled: taskRunner.cancel({ domain: domain as GenerationDomain }) }))
  handle('generation:active', () => taskRunner.activeDomains())
  handle('generation:list', (_event, limit?: number) => database.listGenerationTasks(
    typeof limit === 'number' && limit > 0 && limit <= 100 ? limit : 30
  ))

  // 重试只接受索引，不信任页面当前表单，也不让页面替换原任务的模型或账号。
  handle('generation:retry-candidate', async (event, raw: unknown) => {
    const { taskId, index } = z.object({ taskId: z.string().min(1).max(160), index: z.number().int().min(1).max(60) }).parse(raw)
    const ledger = database.workflow.candidates
    const { domain, input, requestId } = ledger.retryInput(taskId, index)
    const label = `补生成第 ${index} 项`
    if (domain === 'articles' && requestId) {
      const result = await runGeneration(event, 'articles', signal => articleGenerator.retry(
        requestId, item => sendToStream(event, 'articles:stream', item), signal, index
      ), { label })
      if (!result.articles.length) throw new Error(result.failed[0]?.message || '补生成失败')
      return { resultId: result.articles[0].id }
    }
    if (domain !== 'topics' && domain !== 'frameworks') throw new Error('此任务不支持逐项补生成')
    const result = await taskRunner.run({ domain, origin: 'ui', label }, async (signal, context) => {
      ledger.linkRetry(context.taskId, taskId, index)
      return domain === 'topics'
        ? topicGenerator.retryOne(retryTopicsSchema.parse(input), item => sendToStream(event, 'topics:stream', item), signal)
        : frameworkGenerator.retryOne(retryFrameworksSchema.parse(input), item => sendToStream(event, 'frameworks:stream', item), signal)
    })
    return { resultId: result.id }
  })

  handle('providers:presets', () => PROVIDER_PRESETS)
  handle('providers:list', () => database.listProviders())
  handle('providers:save', (_event, raw: SaveProviderInput) => {
    const input = providerSchema.parse(raw)
    const encryptedKey = input.apiKey ? keyStore.encrypt(input.apiKey) : undefined
    return database.saveProvider(input, encryptedKey)
  })
  handle('providers:test-and-save', async (_event, raw: SaveProviderInput) => {
    const input = providerSchema.parse(raw)
    const revision = input.id ? database.getProvider(input.id)?.updatedAt : undefined
    if (input.expectedUpdatedAt && revision !== input.expectedUpdatedAt) throw new Error('连接配置已更新，请重新加载')
    // 各通道分别探测：同一供应商挂几类模型就测几类，全部通过才保存，
    // 避免「对话验证通过、生图端点其实是坏的」这类半可用配置混过保存。
    const enabledModels = input.models.filter((model) => model.enabled)
    const textModel = enabledModels.find((model) => (model.kind ?? 'text') === 'text' && model.isDefault)
      ?? enabledModels.find((model) => (model.kind ?? 'text') === 'text')
    const imageModel = enabledModels.find((model) => model.kind === 'image' && model.isDefault)
      ?? enabledModels.find((model) => model.kind === 'image')
    const searchModel = enabledModels.find((model) => model.kind === 'search' && model.isDefault)
      ?? enabledModels.find((model) => model.kind === 'search')
    let verifiedModel: string | undefined
    if (input.accessMode === 'dreamina-cli') {
      const result = await gateway.testDraft({ providerId: input.id, baseUrl: '', model: input.defaultModel, mode: 'cli' })
      verifiedModel = result.model
    }
    if (textModel && input.accessMode !== 'dreamina-cli') {
      const result = await gateway.testDraft({ providerId: input.id, baseUrl: input.baseUrl, apiKey: input.apiKey, model: textModel.modelId, mode: 'chat' })
      verifiedModel = result.model
    }
    if (imageModel && input.accessMode !== 'dreamina-cli') {
      const result = await gateway.testDraft({ providerId: input.id, baseUrl: input.baseUrl, apiKey: input.apiKey, model: imageModel.modelId, mode: 'image' })
      verifiedModel ??= result.model
    }
    if (searchModel) {
      const result = await gateway.testDraft({ providerId: input.id, baseUrl: input.baseUrl, apiKey: input.apiKey, model: searchModel.modelId, mode: 'search' })
      verifiedModel ??= result.model
    }
    if (!verifiedModel) throw new Error('至少需要启用一个模型')
    const encrypted = input.accessMode === 'dreamina-cli' ? undefined : input.apiKey ? keyStore.encrypt(input.apiKey) : undefined
    return database.saveProvider({ ...input, expectedUpdatedAt: revision }, encrypted, verifiedModel)
  })
  handle('providers:remove', (_event, id: string) => {
    database.removeProvider(requireId(id))
  })

  /** 保存前测试：直接用表单里的接口地址 / 密钥 / 模型做一次最小请求，结果不加密不落库 */
  handle('providers:test-draft', async (_event, raw: ProviderDraftTestInput) => {
    const input = z.object({
      id: z.string().optional(),
      baseUrl: z.string().trim().max(500),
      apiKey: z.string().trim().max(10_000).optional(),
      model: z.string().trim().max(160).optional(),
      mode: z.enum(['chat', 'image', 'search', 'cli']).optional()
    }).parse(raw)
    if ((input.mode ?? 'chat') !== 'cli' && !/^https?:\/\//i.test(input.baseUrl)) throw new Error('请先填写接口地址')
    const result = await gateway.testDraft({
      providerId: input.id,
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      model: input.model,
      mode: input.mode,
      onLog: (entry) => database.recordModelCall({
        providerId: input.id ?? null,
        model: entry.model,
        latencyMs: entry.latencyMs,
        success: entry.success,
        errorKind: entry.errorKind,
        errorMessage: entry.errorMessage
      })
    })
    return { ok: true, ...result }
  })

  /** 模型调用日志（含生成、测试、保存前测试） */
  handle('providers:logs', (_event, providerId?: string) =>
    database.listModelCalls(typeof providerId === 'string' && providerId ? providerId : undefined, 100)
  )

  // ===== 提示词管理 =====
  handle('prompts:list', () => database.listPromptDefs().map((item) => ({ ...item, protocol: getBuiltinPromptProtocol(item.key) })))
  handle('prompts:list-versions', (_event, key: string) => {
    const trimmed = typeof key === 'string' ? key.trim() : ''
    if (!trimmed) throw new Error('缺少提示词 key')
    return database.listPromptVersions(trimmed)
  })
  handle('prompts:update', (_event, raw: { key: string; content: string; note?: string }) => {
    const input = z.object({
      key: z.string().trim().min(1),
      content: z.string(),
      note: z.string().max(200).optional(),
      modelBinding: z.object({ providerId: z.string().min(1), modelId: z.string().min(1) }).nullable().optional()
    }).parse(raw)
    return database.updatePrompt(input.key, input.content, input.note ?? '', input.modelBinding)
  })
  handle('prompts:restore', (_event, raw: { key: string; version: number }) => {
    const input = z.object({ key: z.string().trim().min(1), version: z.number().int().positive() }).parse(raw)
    return database.restorePrompt(input.key, input.version)
  })
  handle('prompts:reset', (_event, key: string) => {
    const trimmed = typeof key === 'string' ? key.trim() : ''
    if (!trimmed) throw new Error('缺少提示词 key')
    return database.resetPrompt(trimmed)
  })

  handle('providers:test', async (_event, id: string) => {
    const providerId = requireId(id)
    const provider = database.getProvider(providerId)
    if (!provider) throw new Error('供应商不存在')
    const startedAt = performance.now()
    try {
      let message: string
      let responseModel: string
      try {
        const result = await gateway.chat({
          providerId,
          temperature: 0,
          maxTokens: 16,
          messages: [
            {
              role: 'user',
              content: '只回复 OK'
            }
          ]
        })
        message = `连接成功 · 模型 ${result.model} 正常响应`
        responseModel = result.model
      } catch (chatError) {
        // 无对话端点的供应商按接入方式回退：CLI 状态 / 生图端点探测 / 搜索端点探测
        if (provider.accessMode === 'dreamina-cli') {
          const fallback = await gateway.testDraft({ providerId, baseUrl: '', model: provider.defaultModel, mode: 'cli' })
          message = fallback.message
          responseModel = fallback.model
        } else if (provider.capabilities.image) {
          const fallback = await gateway.testDraft({
            providerId,
            baseUrl: provider.baseUrl,
            model: provider.defaultModel,
            mode: 'image'
          })
          message = fallback.message
          responseModel = fallback.model
        } else if (provider.models.some((model) => model.enabled && (model.kind ?? 'text') === 'search')) {
          const fallback = await gateway.testDraft({
            providerId,
            baseUrl: provider.baseUrl,
            model: provider.defaultModel,
            mode: 'search'
          })
          message = fallback.message
          responseModel = fallback.model
        } else throw chatError
      }
      const latencyMs = Math.round(performance.now() - startedAt)
      // 双能力供应商补测生图端点（HANDOFF-2026-11-03 已知限制 2 收口）：
      // 文本成功不等于生图配置可用；生图失败只附注不判死——文本端点仍是主要可用性依据
      const imageModel = provider.models.find((model) => model.enabled && model.kind === 'image')
      if (provider.capabilities.image && imageModel) {
        try {
          await gateway.testDraft({ providerId, baseUrl: provider.baseUrl, model: imageModel.modelId, mode: 'image' })
          message += '；生图端点正常'
        } catch (imageError) {
          message += `；生图端点测试失败：${imageError instanceof Error ? imageError.message : '未知错误'}`
        }
      }
      database.recordProviderTest(providerId, 'success')
      return {
        ok: true,
        latencyMs,
        model: responseModel,
        message
      }
    } catch (error) {
      // 失败同样落库：让"已保存"与"验证失败"在界面上可区分，而不是静默回到未验证
      const reason = error instanceof Error ? error.message : String(error)
      database.recordProviderTest(providerId, 'failure', reason)
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - startedAt),
        model: provider.defaultModel,
        message: `验证失败：${reason}`
      }
    }
  })

  // 豆包搜索已并入供应商体系（「搜索」类型模型）：配置与测试都在 providers:* 通道完成
  handle('dreamina:status', () => dreaminaStatus())
  handle('dreamina:login', async () => {
    const info = await dreaminaLogin()
    await shell.openExternal(info.authUrl).catch(() => undefined)
    return info
  })

  handle('accounts:list', () => database.listAccounts())
  handle('accounts:get', (_event, id: string) => database.getAccount(requireId(id)))
  handle('accounts:generate', (event, input: GenerateAccountInput) => {
    const binding = database.getPromptModelBinding('account.generate')
    const target = binding
      ? { providerId: binding.providerId, model: binding.modelId }
      : input.providerId !== undefined
        ? { providerId: requireId(input.providerId), model: input.model }
        : modelRoutes.resolve('account.generate', 'text')
    if (!target) throw new Error('账号定位暂无可用的文本模型，请在提示词中绑定模型后重试')
    return runGeneration(event, 'account', async () => accountGenerator.generate({ ...input, ...target }))
  })
  handle('accounts:save', (_event, input: SaveAccountInput) => {
    const errors = validateAccountFields(input.fields)
    if (errors.length) throw new Error(errors.join('；'))
    if (!input.initialLayoutThemeId) return database.saveAccount(input)
    const themeId = z.string().parse(input.initialLayoutThemeId)
    if (!listLayoutThemes().some(theme => theme.id === themeId)) throw new Error('排版主题不存在')
    return database.atomic(() => {
      const account = database.saveAccount(input)
      database.setAccountLayoutDefault({ accountId: account.id, platform: 'wechat', themeId, expectedVersionId: null })
      return account
    })
  })
  handle('accounts:set-current', (_event, id: string) => {
    database.setCurrentAccount(requireId(id))
  })
  handle('accounts:set-locked', (_event, id: string, locked: boolean) =>
    database.setAccountLocked(requireId(id), Boolean(locked))
  )
  handle('accounts:restore', (_event, input: RestoreVersionInput) =>
    database.restoreAccountVersion(requireId(input.profileId), requireId(input.versionId))
  )
  handle('accounts:remove', (_event, id: string) => {
    database.removeAccount(requireId(id))
  })

  /* ── 账号六维扩展：红线 / 平台绑定 / 长期记忆 ── */
  handle('accounts:redlines:list', (_event, profileId: string) =>
    database.listAccountRedlines(requireId(profileId))
  )
  handle('accounts:redlines:add', (_event, raw: AddAccountRedlineInput) => {
    const input = z.object({
      profileId: z.string().min(1),
      kind: z.enum(['do', 'dont', 'compliance']),
      content: z.string().trim().min(1).max(500)
    }).parse(raw)
    return database.addAccountRedline({ ...input, profileId: requireId(input.profileId) })
  })
  handle('accounts:redlines:remove', (_event, id: string) => {
    database.removeAccountRedline(requireId(id))
  })
  handle('accounts:platforms:list', (_event, profileId: string) =>
    database.listAccountPlatformAccounts(requireId(profileId))
  )
  handle('accounts:platforms:add', (_event, raw: AddAccountPlatformInput) => {
    const input = z.object({
      profileId: z.string().min(1),
      platform: z.string().trim().min(1).max(30),
      handle: z.string().trim().min(1).max(100),
      note: z.string().trim().max(200).optional()
    }).parse(raw)
    return database.addAccountPlatformAccount({ ...input, profileId: requireId(input.profileId) })
  })
  handle('accounts:platforms:remove', (_event, id: string) => {
    database.removeAccountPlatformAccount(requireId(id))
  })
  handle('accounts:memories:list', (_event, profileId: string) =>
    database.listAccountMemories(requireId(profileId))
  )
  handle('accounts:memories:add', (_event, raw: AddAccountMemoryInput) => {
    const input = z.object({
      profileId: z.string().min(1),
      insight: z.string().trim().min(1).max(500),
      action: z.string().trim().max(500).optional(),
      source: z.string().trim().max(50).optional(),
      memoryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    }).parse(raw)
    return database.addAccountMemory({ ...input, profileId: requireId(input.profileId) })
  })
  handle('accounts:memories:remove', (_event, id: string) => {
    database.removeAccountMemory(requireId(id))
  })
  handle('accounts:samples:list', (_event, profileId: string) =>
    database.listAccountStyleSamples(requireId(profileId))
  )
  handle('accounts:samples:save', (_event, raw: SaveAccountStyleSampleInput) => {
    const input = z.object({
      id: z.string().min(1).optional(),
      profileId: z.string().min(1),
      title: z.string().trim().min(1).max(120),
      excerpt: z.string().trim().min(1).max(8000),
      tag: z.string().trim().max(30).optional(),
      note: z.string().trim().max(300).optional(),
      enabled: z.boolean().optional(),
      sortOrder: z.number().int().min(0).max(1000).optional()
    }).parse(raw)
    return database.saveAccountStyleSample({
      ...input,
      id: input.id ? requireId(input.id) : undefined,
      profileId: requireId(input.profileId)
    })
  })
  handle('accounts:samples:remove', (_event, id: string) => {
    database.removeAccountStyleSample(requireId(id))
  })

  handle('hotspots:bootstrap', () => hotspotService.bootstrap())
  handle('hotspots:preferences:save', (_event, raw: SaveHotSourcePreferencesInput) => {
    const input = z.object({
      preferences: z.array(z.object({
        sourceId: z.string().regex(/^[a-z0-9][a-z0-9/-]*$/i).max(100),
        hidden: z.boolean(),
        sortOrder: z.number().int().nonnegative()
      })).max(200)
    }).superRefine((value, context) => {
      const ids = value.preferences.map((preference) => preference.sourceId)
      if (new Set(ids).size !== ids.length) {
        context.addIssue({ code: 'custom', message: '平台偏好不能重复', path: ['preferences'] })
      }
    }).parse(raw)
    return database.saveHotSourcePreferences(input.preferences)
  })
  handle('hotspots:refresh', (_event, sourceIds?: string[]) => {
    if (sourceIds && (!Array.isArray(sourceIds) || sourceIds.some((id) => typeof id !== 'string'))) {
      throw new Error('热点源参数无效')
    }
    return hotspotService.refresh(sourceIds)
  })
  handle('hotspots:favorites:list', (_event, includeArchived?: boolean) => database.listHotFavorites(includeArchived === true))
  handle('hotspots:favorites:add', (_event, raw: AddHotFavoriteInput) => {
    const input = z.object({
      hotItem: hotItemSchema,
      accountId: z.string().uuid().optional(),
      tags: favoriteTagsSchema.optional()
    }).parse(raw)
    return database.addHotFavorite(input)
  })
  handle('hotspots:favorites:update-tags', (_event, raw: UpdateHotFavoriteTagsInput) => {
    const input = z.object({
      id: z.string().uuid(),
      tags: favoriteTagsSchema
    }).parse(raw)
    return database.updateHotFavoriteTags(input.id, input.tags)
  })
  handle('hotspots:favorites:remove', (_event, id: string) => {
    database.removeHotFavorite(requireId(id))
  })
  handle('hotspots:favorites:set-status', (_event, raw: unknown) => {
    const input = z.object({ id: z.string().uuid(), status: z.enum(['active', 'archived']) }).parse(raw)
    return database.setHotFavoriteStatus(input.id, input.status)
  })
  handle('hotspots:labels:list', () => database.listHotLabels())
  handle('hotspots:labels:save', (_event, raw: unknown) => {
    const input = z.object({ id: z.string().max(200).optional(), name: z.string().trim().min(1).max(10) }).parse(raw)
    return database.saveHotLabel(input)
  })
  handle('hotspots:labels:remove', (_event, id: string) => database.removeHotLabel(id))
  handle('hotspots:weibo:status', () => {
    const meta = database.getWeiboSessionMeta()
    return { configured: keyStore.hasWeiboCookie(), updatedAt: meta?.updatedAt }
  })
  handle('hotspots:weibo:save', (_event, raw: unknown) => {
    const cookie = typeof raw === 'string'
      ? z.string().trim().min(1).max(8_000).parse(raw)
      : z.object({ cookie: z.string().trim().min(1).max(8_000) }).parse(raw).cookie
    keyStore.saveWeiboCookie(cookie)
    const meta = database.getWeiboSessionMeta()
    return { configured: true, updatedAt: meta?.updatedAt }
  })
  handle('hotspots:weibo:login', () => weiboLoginService.login())
  handle('hotspots:weibo:clear', () => {
    keyStore.clearWeiboCookie()
  })
  handle('hotspots:filter', (event, raw: FilterHotspotsInput) => {
    const input = z.object({
      accountId: z.string().uuid(),
      providerId: providerIdSchema,
      model: z.string().trim().min(1).max(160),
      items: z.array(hotItemSchema).min(1).max(200)
    }).parse(raw)
    return runGeneration(event, 'hotspot-filter', (signal) =>
      hotspotFilter.filter(input, (streamEvent) => sendToStream(event, 'hotspots:stream', streamEvent), signal))
  })

  handle('topics:schema:get', () => database.getTopicSchema())
  handle('topics:schema:save', (_event, raw: TopicSchemaField[]) => {
    const fields = z.array(z.object({
      id: z.string().uuid().optional(),
      name: z.string().trim().min(1).max(50),
      required: z.boolean(),
      sortOrder: z.number().int().nonnegative()
    })).min(1).max(20).parse(raw).map((field, index) => ({
      id: field.id ?? crypto.randomUUID(),
      name: field.name.trim(),
      required: field.required,
      sortOrder: index
    }))
    const errors = validateTopicSchema(fields)
    if (errors.length) throw new Error(errors.join('；'))
    return database.saveTopicSchema(fields)
  })
  handle('topics:schema:reset', () => database.resetTopicSchema())
  handle('topics:list', (_event, libraryOnly?: boolean) => database.listTopics(Boolean(libraryOnly)))
  handle('topics:generate', (event, raw: GenerateTopicsInput) => {
    const input = z.object({
      accountIds: z.array(z.string().uuid()).max(10).optional(),
      providerId: providerIdSchema,
      model: z.string().trim().min(1).max(160),
      seedKeywords: z.array(z.string().trim().min(1).max(4_000)).min(1).max(10),
      mode: z.enum(['round-robin', 'exhaustive']).optional(),
      relatedHotFavoriteIds: z.array(z.string().uuid()).max(30),
      count: z.number().int().min(1).max(5)
    }).parse(raw)
    return runGeneration(event, 'topics', (signal) =>
      topicGenerator.generate(input, (streamEvent) => sendToStream(event, 'topics:stream', streamEvent), signal))
  })
  handle('topics:retry-one', (event, raw: RetryTopicInput) => {
    const input = retryTopicsSchema.parse(raw)
    return runGeneration(event, 'topics', (signal) =>
      topicGenerator.retryOne(input, (streamEvent) => sendToStream(event, 'topics:stream', streamEvent), signal))
  })
  handle('topics:save', (_event, raw: SaveTopicInput) => {
    const input = z.object({
      id: z.string().uuid().optional(),
      seedKeyword: z.string().trim().min(1).max(4_000),
      accountIds: z.array(z.string().uuid()).max(10),
      relatedHotIds: z.array(z.string().uuid()).max(30),
      status: z.enum(['draft', 'locked']),
      source: z.enum(['ai', 'manual', 'restore']),
      fields: z.record(z.string().trim().min(1).max(50), z.string().max(20_000)).refine(
        (fields) => Object.keys(fields).length > 0 && Object.keys(fields).length <= 30,
        '请至少填写一个选题字段'
      ),
      providerId: providerIdSchema.optional(),
      model: z.string().trim().min(1).max(160).optional()
    }).parse(raw)
    return database.saveTopic(input)
  })
  handle('topics:set-locked', (_event, id: string, locked: boolean) =>
    database.setTopicLocked(requireId(id), Boolean(locked))
  )
  handle('topics:set-in-library', (_event, id: string, inLibrary: boolean) =>
    database.setTopicInLibrary(requireId(id), Boolean(inLibrary))
  )
  handle('topics:remove', (_event, id: string) => database.removeTopic(requireId(id)))

  handle('materials:list', () => database.listMaterials())
  handle('materials:usage', () => database.materialUsage())
  handle('materials:search', (_event, raw: MaterialSearchInput) => {
    const input = z.object({
      query: z.string().trim().min(1).max(100),
      type: z.enum(['web', 'image']),
      count: z.number().int().positive().optional(),
      timeRange: z.string().trim().max(30).optional(),
      sites: z.string().trim().max(2_000).optional(),
      authorityOnly: z.boolean().optional()
    }).superRefine((value, context) => {
      if (value.type === 'web' && value.count && value.count > 50) context.addIssue({ code: 'custom', message: '网页搜索最多返回 50 条', path: ['count'] })
      if (value.type === 'image' && value.count && value.count > 5) context.addIssue({ code: 'custom', message: '图片搜索最多返回 5 条', path: ['count'] })
    }).parse(raw)
    return materialSearchService.search(input)
  })
  handle('materials:add-search-result', (_event, raw: AddSearchMaterialInput) => {
    const webResult = z.object({
      id: z.string().trim().min(1).max(300), title: z.string().trim().min(1).max(2_000),
      summary: z.string().max(20_000), snippet: z.string().max(5_000), sourceUrl: z.string().url(),
      sourceName: z.string().max(300).optional(), publishedAt: z.string().max(100).optional(),
      authority: z.string().max(100).optional(), relevanceScore: z.number().min(0).max(1).optional()
    })
    const imageResult = z.object({
      id: z.string().trim().min(1).max(300), title: z.string().trim().min(1).max(2_000), sourceUrl: z.string().url(),
      sourceName: z.string().max(300).optional(), publishedAt: z.string().max(100).optional(), imageUrl: z.string().url(),
      imageWidth: z.number().int().positive().optional(), imageHeight: z.number().int().positive().optional(),
      imageShape: z.string().max(100).optional(), watermark: z.string().max(20).optional()
    })
    const input = z.object({
      result: z.union([webResult, imageResult]),
      query: z.string().trim().min(1).max(100),
      relatedTopicId: z.string().uuid().optional()
    }).parse(raw)
    const result = input.result
    const isImage = 'imageUrl' in result
    return database.addSearchMaterial(isImage ? {
      kind: 'image', origin: 'doubao_image', externalId: result.id, title: result.title, summary: '',
      sourceUrl: result.sourceUrl, sourceName: result.sourceName, query: input.query,
      relatedTopicId: input.relatedTopicId, publishedAt: result.publishedAt, imageUrl: result.imageUrl,
      imageWidth: result.imageWidth, imageHeight: result.imageHeight, imageShape: result.imageShape,
      watermark: result.watermark
    } : {
      kind: 'web', origin: 'doubao_web', externalId: result.id, title: result.title, summary: result.summary,
      sourceUrl: result.sourceUrl, sourceName: result.sourceName, query: input.query,
      relatedTopicId: input.relatedTopicId, publishedAt: result.publishedAt, authority: result.authority,
      relevanceScore: result.relevanceScore
    })
  })
  handle('materials:document', (_event, id: string) => database.workflow.getDocument(requireId(id)))
  handle('materials:preview-context', (_event, raw: unknown) => {
    const input = z.object({ ids: z.array(z.string().uuid()).max(30), query: z.string().max(30000), providerId: providerIdSchema.optional(), model: z.string().max(160).optional(), baseText: z.string().max(200000).optional() }).parse(raw)
    const materials = database.listMaterials().filter(item => input.ids.includes(item.id) && item.kind !== 'image')
    if (materials.length !== new Set(input.ids).size) throw new Error('部分素材已删除或不是文字素材')
    const budget = input.providerId && input.model ? contextBudget(database, input.providerId, input.model, input.baseText ?? '') : 16000
    return buildMaterialContext(database, materials, input.query, budget)
  })
  const manualMaterialSchema = z.object({
    title: z.string().trim().min(1).max(500), summary: z.string().trim().min(1).max(3_000),
    sourceUrl: z.string().trim().url().refine(url => Boolean(resolveExternalUrl(url)), '请填写有效的 http(s) URL').optional(),
    sourceNote: z.string().trim().max(500).optional(),
    relatedTopicId: z.string().uuid().optional()
  })
  handle('materials:add-manual', (_event, raw: SaveManualMaterialInput) =>
    database.addManualMaterial(manualMaterialSchema.parse(raw)))
  handle('materials:update-manual', (_event, id: string, raw: SaveManualMaterialInput) =>
    database.updateManualMaterial(requireId(id), manualMaterialSchema.parse(raw)))
  handle('materials:remove', (_event, id: string) => database.removeMaterial(requireId(id)))
  handle('materials:add-file',(_e,raw:unknown)=>{const input=z.object({fileName:z.string().trim().min(1).max(300),data:z.instanceof(ArrayBuffer),relatedTopicId:z.string().uuid().optional()}).parse(raw);return fileMaterials.importFromUpload(input)})
  handle('materials:add-url', (_e, raw: unknown) => {
    const input = z.object({ url: z.string().trim().min(1).max(4_000), relatedTopicId: z.string().uuid().optional() }).parse(raw)
    return urlMaterials.importFromUrl(input)
  })

  // content 允许为空：手动新建框架先立骨架、后填内容（AI 生成路径永远带内容，不受影响）
  const frameworkSectionsSchema = z.array(z.object({
    name: z.string().trim().min(1).max(50),
    content: z.string().trim().max(20_000)
  })).min(1).max(20).superRefine((sections, context) => {
    const names = sections.map((section) => section.name)
    if (new Set(names).size !== names.length) {
      context.addIssue({ code: 'custom', message: '框架章节名称不能重复' })
    }
  })
  const templateSchema = z.object({
    id: z.string().trim().min(1).max(100).optional(),
    name: z.string().trim().min(1).max(80),
    sections: z.array(z.string().trim().min(1).max(50)).min(1).max(20),
    isDefault: z.boolean()
  }).superRefine((value, context) => {
    if (new Set(value.sections).size !== value.sections.length) {
      context.addIssue({ code: 'custom', message: '模板章节名称不能重复', path: ['sections'] })
    }
  })
  handle('frameworks:templates:list', () => database.listFrameworkTemplates())
  handle('frameworks:templates:save', (_event, raw: SaveFrameworkTemplateInput) =>
    database.saveFrameworkTemplate(templateSchema.parse(raw))
  )
  handle('frameworks:list', () => database.listFrameworks())
  handle('frameworks:generate', (event, raw: GenerateFrameworksInput) => {
    const input = z.object({
      topicId: z.string().uuid().optional(), accountId: z.string().uuid().optional(),
      materialIds: z.array(z.string().uuid()).max(30), templateId: z.string().min(1).max(100),
      manualTopic: z.string().trim().max(2_000).optional(), providerId: providerIdSchema,
      model: z.string().trim().min(1).max(160), count: z.number().int().min(1).max(3),
      research: z.boolean().optional(),
      useSkill: z.boolean().optional()
    }).parse(raw)
    return runGeneration(event, 'frameworks', (signal) =>
      frameworkGenerator.generate(input, (streamEvent) => sendToStream(event, 'frameworks:stream', streamEvent), signal))
  })
  handle('frameworks:retry-one', (event, raw: RetryFrameworkInput) => {
    const input = retryFrameworksSchema.parse(raw)
    return runGeneration(event, 'frameworks', (signal) =>
      frameworkGenerator.retryOne(input, (streamEvent) => sendToStream(event, 'frameworks:stream', streamEvent), signal))
  })
  handle('frameworks:versions', (_e, id: string) => database.listFrameworkVersions(requireId(id)))
  handle('frameworks:templates:reset', (_e, id: string) => database.resetFrameworkTemplate(id))
  handle('frameworks:save', (_event, raw: SaveFrameworkInput) => {
    const input = z.object({
      id: z.string().uuid().optional(), topicId: z.string().uuid().optional(), accountId: z.string().uuid().optional(),
      materialIds: z.array(z.string().uuid()).max(30), templateId: z.string().min(1).max(100).optional(),
      manualTopic: z.string().trim().max(2_000), status: z.enum(['draft', 'locked']),
      sections: frameworkSectionsSchema, providerId: providerIdSchema.optional(),
      model: z.string().trim().min(1).max(160).optional()
    }).parse(raw)
    return database.saveManualFramework(input)
  })
  handle('frameworks:set-locked', (_event, id: string, locked: boolean) =>
    database.setFrameworkLocked(requireId(id), Boolean(locked))
  )
  handle('frameworks:remove', (_event, id: string) => database.removeFramework(requireId(id)))

  const articleIdSchema = z.string().uuid()
  handle('articles:list', () => database.listArticles())
  handle('articles:get', (_event, id: string) => database.getArticle(requireId(id)))
  handle('articles:fact-context', (_event, id: string) => {
    const article = database.getArticle(requireId(id))
    if (!article) throw new Error('文章不存在')
    return { versionId: article.currentVersionId, evidence: database.workflow.getEvidence(article.currentVersionId), confirmed: database.workflow.factConfirmations(article.currentVersionId) }
  })
  handle('articles:fact-confirm', (_event, raw: unknown) => {
    const input = z.object({ articleId: z.string().uuid(), versionId: z.string().uuid(), key: z.string().min(1).max(100), confirmed: z.boolean() }).parse(raw)
    const article = database.getArticle(input.articleId)
    if (!article || article.currentVersionId !== input.versionId) throw new Error('文章版本已变化，请重新读取后核对')
    database.workflow.setFactConfirmation(input.versionId, input.key, input.confirmed)
  })
  handle('articles:generate', (event, raw: GenerateArticlesInput) => {
    const input = z.object({
      frameworkId: articleIdSchema.optional(), accountId: articleIdSchema.optional(),
      accountSelection: z.discriminatedUnion('mode', [z.object({ mode: z.literal('inherit') }), z.object({ mode: z.literal('none') }), z.object({ mode: z.literal('specific'), accountId: articleIdSchema })]).optional(),
      materialIds: z.array(articleIdSchema).max(30), manualOutline: z.string().trim().min(1).max(30_000).optional(),
      providerId: providerIdSchema, model: z.string().trim().min(1).max(160), count: z.number().int().min(1).max(3),
      polish: z.boolean().optional()
    }).refine((value) => Boolean(value.frameworkId || value.manualOutline), { message: '请选择框架或填写手动框架' }).parse(raw)
    return runGeneration(event, 'articles', (signal) =>
      articleGenerator.generate(input, (streamEvent) => sendToStream(event, 'articles:stream', streamEvent), signal))
  })
  handle('clipboard:prepare-layout', async (_event, raw: unknown) => {
    const input = z.object({ layoutId: z.string().uuid(), mode: z.enum(['wechat', 'placeholders']) }).parse(raw)
    const result = await wechatPublishService.prepareClipboard(input.layoutId, input.mode)
    clipboard.write({ html: result.html, text: result.text })
    return { imageCount: result.imageCount }
  })
  handle('clipboard:writeRichText', (_event, raw: { html: string; text: string }) => {
    const input = z.object({ html: z.string().min(1).max(3_000_000), text: z.string().max(1_000_000) }).parse(raw)
    // 公众号等富文本编辑器读取的是剪贴板中的 HTML 格式，只写纯文本会丢掉全部样式
    if (/moliu-asset:/i.test(input.html)) throw new Error('本地图片需先准备，或选择手动插图复制')
    clipboard.write({ html: input.html, text: input.text })
    return true
  })
  handle('articles:revise', (event, raw: ReviseArticleInput) => {
    const input = z.object({
      revisionMode: z.enum(['new-version', 'new-candidates']),
      articleId: articleIdSchema, instruction: z.string().trim().min(1).max(8_000), alignFramework: z.boolean(),
      providerId: providerIdSchema, model: z.string().trim().min(1).max(160), count: z.number().int().min(1).max(3),
      baseMarkdown: z.string().max(200_000).optional(), expectedVersionId: articleIdSchema.optional(), draftRevision: z.number().int().nonnegative().optional()
    }).parse(raw)
    return runGeneration(event, 'articles', (signal) =>
      articleGenerator.revise(input, (streamEvent) => sendToStream(event, 'articles:stream', streamEvent), signal))
  })
  handle('articles:revise-selection', (event, raw: ReviseSelectionInput) => {
    const input = z.object({
      articleId: articleIdSchema,
      baseMarkdown: z.string().max(200_000).optional(),
      selectionStart: z.number().int().nonnegative(),
      selectionEnd: z.number().int().nonnegative(),
      instruction: z.string().trim().min(1).max(2_000),
      providerId: providerIdSchema,
      model: z.string().trim().min(1).max(160)
    }).refine((value) => value.selectionEnd > value.selectionStart, { message: '请先选中需要改写的正文片段' }).parse(raw)
    // 独立锁键：与整篇生成（锁键 articles）互不阻塞，同一篇文章的选区改写互斥；占文本槽位、可取消、记台账
    return runGeneration(event, 'articles', (signal) => articleGenerator.reviseSelection(input, signal), { lockKey: `selection:${input.articleId}`, label: '选区改写' })
  })
  handle('articles:generate-titles', (event, raw: GenerateTitlesDigestInput) => {
    const input = z.object({
      articleId: articleIdSchema,
      baseMarkdown: z.string().max(200_000).optional(),
      providerId: providerIdSchema,
      model: z.string().trim().min(1).max(160)
    }).parse(raw)
    return runGeneration(event, 'articles', (signal) => titleDigestService.generate(input, signal), { lockKey: `titles:${input.articleId}`, label: '标题摘要' })
  })
  handle('articles:requests', () => articleGenerator.listRequests())
  handle('articles:summary', (_event, id: string) => database.workflow.getSummary(requireId(id)))
  handle('visuals:manual-pack', (_event, raw: string) => database.createManualVisualPack(requireId(raw)))
  handle('articles:adopt-candidate', (_event, raw: unknown) => {
    const input = z.object({ articleId: z.string().uuid(), candidateId: z.string().uuid(), expectedVersionId: z.string().uuid(), expectedCandidateVersionId: z.string().uuid() }).parse(raw)
    return titleDigestService.adoptCandidate(input)
  })
  handle('articles:retry-request', (event, raw: string) => runGeneration(event, 'articles', signal => articleGenerator.retry(requireId(raw), stream => sendToStream(event, 'articles:stream', stream), signal)))
  handle('articles:continue-result', (event, raw: unknown) => {
    const input = z.object({ id: z.string().uuid(), index: z.number().int().positive() }).parse(raw)
    return runGeneration(event, 'articles', signal => articleGenerator.continueResult(input.id, input.index, stream => sendToStream(event, 'articles:stream', stream), signal))
  })
  handle('articles:recover-result', (_event, raw: unknown) => {
    const input = z.object({ id: z.string().uuid(), index: z.number().int().positive(), markdown: z.string().trim().min(1).max(200000) }).parse(raw)
    return articleGenerator.recover(input.id, input.index, input.markdown)
  })
  handle('articles:save', (_event, raw: SaveArticleInput) => {
    const input = z.object({
      id: articleIdSchema.optional(), frameworkId: articleIdSchema.optional(), accountId: articleIdSchema.optional(),
      materialIds: z.array(articleIdSchema).max(30), manualOutline: z.string().max(30_000), status: z.enum(['draft', 'locked']),
      rawMarkdown: z.string().trim().min(1).max(200_000), source: z.enum(['generate', 'revise', 'manual', 'restore']),
      instruction: z.string().max(8_000).optional(), providerId: providerIdSchema.optional(),
      model: z.string().trim().min(1).max(160).optional(), expectedVersionId: articleIdSchema.optional(), draftRevision: z.number().int().nonnegative().optional()
    }).parse(raw)
    return database.saveArticle(input)
  })
  handle('articles:restore', (_event, raw: RestoreArticleVersionInput) => {
    const input = z.object({ articleId: articleIdSchema, versionId: articleIdSchema }).parse(raw)
    return database.restoreArticleVersion(input.articleId, input.versionId)
  })
  handle('articles:rename-version', (_event, raw: RenameArticleVersionInput) => {
    const input = z.object({ articleId: articleIdSchema, versionId: articleIdSchema, label: z.string().max(60) }).parse(raw)
    return database.renameArticleVersion(input.articleId, input.versionId, input.label)
  })
  handle('articles:set-locked', (_event, id: string, locked: boolean) => database.setArticleLocked(requireId(id), Boolean(locked)))
  handle('articles:remove', (_event, id: string) => database.removeArticle(requireId(id)))
  handle('articles:summaries', (_event, raw: unknown = {}) => database.workflow.listSummaries(z.object({
    offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(500).optional(),
    search: z.string().max(200).optional(), status: z.enum(['draft', 'locked']).optional(),
    accountId: articleIdSchema.optional(), dirtyOnly: z.boolean().optional()
  }).parse(raw)))
  handle('articles:draft:get', (_event, id: string) => database.workflow.getDraft(requireId(id)))
  handle('articles:draft:save', (_event, raw: unknown) => database.workflow.saveDraft(z.object({
    articleId: articleIdSchema, baseVersionId: articleIdSchema, content: z.string().max(200_000), expectedRevision: z.number().int().nonnegative().optional()
  }).parse(raw)))
  handle('articles:draft:discard', (_event, id: string) => database.workflow.discardDraft(requireId(id)))
  handle('articles:draft:commit', (_event, id: string, revision: number) => database.commitWorkDraft(requireId(id), z.number().int().positive().parse(revision)))
  handle('reviews:roles:list',()=>database.listReviewRoles())
  handle('reviews:roles:save',(_e,raw:SaveReviewRoleInput)=>database.saveReviewRole(z.object({id:z.string().optional(),name:z.string().trim().min(1).max(80),systemPrompt:z.string().trim().min(1).max(12000),providerId:providerIdSchema.optional(),model:z.string().trim().max(160).optional(),extractionTag:z.string().trim().min(1).max(50),extractionOccurrence:z.enum(['first','last']),dimensions:z.array(z.string().trim().min(1).max(50)).max(10),sortOrder:z.number().int().min(0)}).parse(raw)))
  handle('reviews:roles:remove',(_e,id:string)=>database.removeReviewRole(requireId(id)))
  handle('reviews:roles:export',()=>reviewService.exportRoles())
  handle('reviews:roles:import',()=>reviewService.importRoles())
  handle('reviews:tasks:list',(_e,articleId?:string)=>database.listReviewTasks(articleId))
  handle('reviews:manual-task',(_e,articleId:string)=>{const id=z.string().uuid().parse(articleId);const article=database.getArticle(id);if(!article)throw new Error('文章不存在');return database.createReviewTask({articleId:article.id,articleVersionId:article.currentVersionId,articleVersionNumber:article.versionCount,roleIds:[]})})
  handle('reviews:start',(event,raw:StartReviewInput)=>{const input=z.object({articleId:z.string().uuid(),roleIds:z.array(z.string().uuid()).min(1).max(10),fallbackProviderId:providerIdSchema,fallbackModel:z.string().min(1).max(160)}).parse(raw);return runGeneration(event,'reviews',(signal)=>reviewService.start(input,(streamEvent)=>sendToStream(event,'reviews:stream',streamEvent),signal))})
  handle('reviews:problems:update',(_e,raw:UpdateReviewProblemInput)=>database.updateReviewProblem(z.object({id:z.string().uuid(),position:z.string().min(1),severity:z.enum(['high','medium','low']),issue:z.string().min(1),suggestion:z.string().min(1),adopted:z.boolean()}).parse(raw)))
  handle('reviews:problems:set-adopted',(_e,raw:{taskId:string;adopted:boolean})=>{const x=z.object({taskId:z.string().uuid(),adopted:z.boolean()}).parse(raw);database.setReviewTaskProblemsAdopted(x.taskId,x.adopted)})
  handle('reviews:problems:add',(_e,raw:AddManualReviewProblemInput)=>{const x=z.object({taskId:z.string().uuid(),position:z.string().min(1),severity:z.enum(['high','medium','low']),issue:z.string().min(1),suggestion:z.string().min(1)}).parse(raw);const task=database.getReviewTask(x.taskId);const created=database.addReviewOpinion({taskId:x.taskId,dimensions:[],overallSuggestion:'',rawXml:'',extractionMatched:true,problems:[{...x,adopted:true,isManual:true}] });if(task&&task.status==='running'&&!task.roleIds.length)database.finishReviewTask(task.id,'completed',[]);return created.problems[0]})
  handle('reviews:apply',(event,taskId:string,providerId:string,model:string,force?:boolean)=>runGeneration(event,'reviews',(signal)=>reviewService.apply(requireId(taskId),requireId(providerId),model,{force:Boolean(force)},(streamEvent)=>sendToStream(event,'reviews:stream',streamEvent),signal)))
  handle('visuals:list',(_e,articleId?:string)=>database.listVisualPacks(articleId?requireId(articleId):undefined))
  handle('visuals:list-assets',(_e,packId:string)=>database.listVisualAssets(requireId(packId)))
  handle('visuals:import-image-data',(_e,raw:unknown)=>{const input=z.object({packId:z.string().uuid(),kind:z.enum(['cover','inline','release']),slot:z.number().int().min(0).max(30).optional(),prompt:z.string().trim().max(8_000),fileName:z.string().trim().min(1).max(300),data:z.instanceof(ArrayBuffer)}).parse(raw);return visualAssets.importFromData(input)})
  handle('layouts:list',(_e,articleId?:string)=>database.listArticleLayouts(articleId?requireId(articleId):undefined))
  handle('layouts:themes',()=>listLayoutThemes())
  handle('layouts:genres',()=>listArticleGenres())
  // 实时预览：复用与正式排版完全相同的渲染函数，保证「预览即所得」。
  // 刻意不落库——预览是高频调用，存盘会带来无意义的版本记录。
  handle('layouts:renderPreview',(_e,raw:unknown)=>{
    const input=z.object({
      articleId:z.string().uuid().optional(),
      markdown:z.string().max(200_000),
      platform:z.enum(['wechat','xiaohongshu','web']).default('wechat'),
      themeId:z.string().trim().min(1).max(60).optional()
    }).parse(raw)
    const accountId=input.articleId?database.getArticle(input.articleId)?.accountId:undefined
    const binding=accountId&&!input.themeId?database.getAccountLayoutDefault(accountId,input.platform):null
    const rendered=renderLayoutMarkdown(input.markdown,input.platform,input.themeId??binding?.themeId,binding?.customCss,binding?.styleConfig)
    // 一并返回合规校验结果：预览时就能告知「这个写法发出去会丢格式」，
    // 这是实时预览独有的价值——不预览就看不到
    return { ...rendered, violations: validateWechatLayout({ html: rendered.html, title: rendered.title }) }
  })
  // 发布相关 IPC 由独立模块注册（远端提交已重构为 registerPublishingIpc）
  registerPublishingIpc(handle, database, keyStore, wechatPublishService)
  registerPublishCardsIpc(handle, container)
  // 应用设置：文本参考单价、各环节默认模型
  registerSettingsIpc(handle, database, modelRoutes)
  // 外部内容导入：文件读取与解析留在主进程，renderer 只拿预览与结果
  registerImportsIpc(handle, contentImport)
  handle('layouts:preview-sample',(_e,raw:unknown)=>{
    const input=z.object({platform:z.enum(['wechat','xiaohongshu','web']),themeId:z.string().trim().min(1).max(60).optional(),customCss:z.string().max(20_000).optional(),styleConfig:layoutStyleConfigSchema.optional(),sampleId:z.enum(WECHAT_LAYOUT_SAMPLE_OPTIONS.map(sample => sample.value)).optional()}).parse(raw)
    if(input.themeId&&input.themeId!=='custom'&&!listLayoutThemes().some((theme)=>theme.id===input.themeId))throw new Error('排版主题不存在')
    return articleLayoutService.previewSample(input)
  })
  handle('layouts:preview-article',(_e,raw:unknown)=>{
    const input=z.object({articleId:z.string().uuid(),platform:z.enum(['wechat','xiaohongshu','web']),themeId:z.string().trim().min(1).max(60).optional(),customCss:z.string().max(20_000).optional(),styleConfig:layoutStyleConfigSchema.optional(),plan:layoutPlanSchema.optional()}).parse(raw)
    if(input.themeId&&input.themeId!=='custom'&&!listLayoutThemes().some((theme)=>theme.id===input.themeId))throw new Error('排版主题不存在')
    return articleLayoutService.previewArticle(input)
  })
  // 渲染级检测（阶段四）：隐藏 BrowserWindow 真实测量溢出/叠字。
  // 静态校验器查"写法"，这里查"渲染"；推送前还会自动再跑一遍（见 ipc-publishing）
  handle('layouts:render-check', async (_e, layoutId: string) => {
    const layout = database.getArticleLayout(requireId(layoutId))
    if (!layout) throw new Error('排版稿不存在')
    return checkLayoutRendering(layout.html)
  })
  handle('layouts:check-wechat-output', (_e, layoutId: string) => {
    const layout = database.getArticleLayout(requireId(layoutId))
    if (!layout || layout.platform !== 'wechat') throw new Error('请选择微信公众号排版稿')
    return validateWechatLayout({ html: layout.html, title: layout.title })
  })
  handle('layouts:account-default:get',(_e,accountId:string,platform:unknown)=>database.getAccountLayoutDefault(requireId(accountId),z.enum(['wechat','xiaohongshu','web']).parse(platform)))
  handle('layouts:account-versions:list',(_e,accountId:string,platform:unknown)=>database.listAccountLayoutVersions(requireId(accountId),z.enum(['wechat','xiaohongshu','web']).parse(platform)))
  handle('layouts:account-draft:get',(_e,accountId:string,platform:unknown)=>database.getAccountLayoutDraft(requireId(accountId),z.enum(['wechat','xiaohongshu','web']).parse(platform)))
  handle('layouts:account-templates:list', (_event, accountId: string) => database.accountLayoutTemplates.list(requireId(accountId)))
  const collectionAccount = (articleId: string): string => {
    const accountId = database.getArticle(articleId)?.accountId
    if (!accountId) throw new Error('请先为文章关联账号')
    return accountId
  }
  handle('layouts:collections:list', (_event, raw: string) => {
    const articleId = requireId(raw)
    return database.accountLayoutTemplates.listCollections(articleId, collectionAccount(articleId))
  })
  handle('layouts:collections:save', (_event, raw: unknown) => {
    const input = z.object({ articleId: z.string().uuid(), collectionId: z.string().uuid().optional(), name: z.string().trim().min(1).max(80), templateId: z.string().uuid().nullable() }).parse(raw)
    return database.accountLayoutTemplates.saveCollection(collectionAccount(input.articleId), input.name, input.templateId, input.collectionId)
  })
  handle('layouts:collections:assign', (_event, raw: string, collection: unknown) => {
    const articleId = requireId(raw)
    database.accountLayoutTemplates.assignCollection(articleId, collectionAccount(articleId), z.string().uuid().nullable().parse(collection))
  })
  handle('layouts:account-templates:save', (_event, raw: unknown) => {
    const { id, expectedRevision, ...template } = z.object({
      accountId: z.string().uuid(), name: z.string().trim().min(1).max(80),
      themeId: z.string().trim().min(1).max(60), styleConfig: layoutStyleConfigSchema,
      customCss: z.string().max(20_000).optional(), id: z.string().uuid().optional(),
      expectedRevision: z.number().int().min(1).optional()
    }).strict().parse(raw)
    if (template.themeId !== 'custom' && !listLayoutThemes().some(theme => theme.id === template.themeId)) throw new Error('排版主题不存在')
    if ((id === undefined) !== (expectedRevision === undefined)) throw new Error('更新模板需要同时提供模板标识和版本')
    return database.accountLayoutTemplates.save(id && expectedRevision !== undefined ? { ...template, id, expectedRevision } : template)
  })
  handle('layouts:account-templates:remove', (_event, accountId: string, id: string, expectedRevision: unknown) =>
    database.accountLayoutTemplates.remove(requireId(accountId), requireId(id), z.number().int().min(1).parse(expectedRevision)))
  handle('layouts:account-draft:save',(_e,raw:unknown)=>{
    const input=z.object({accountId:z.string().uuid(),platform:z.enum(['wechat','xiaohongshu','web']),themeId:z.string().trim().min(1).max(60),styleConfig:layoutStyleConfigSchema,customCss:z.string().max(20_000).optional(),baseVersionId:z.string().uuid().nullable(),expectedRevision:z.number().int().min(0)}).parse(raw)
    if(input.themeId!=='custom'&&!listLayoutThemes().some((theme)=>theme.id===input.themeId))throw new Error('排版主题不存在')
    return database.saveAccountLayoutDraft(input)
  })
  handle('layouts:account-draft:activate',(_e,accountId:string,platform:unknown,revision:unknown)=>database.activateAccountLayoutDraft(requireId(accountId),z.enum(['wechat','xiaohongshu','web']).parse(platform),z.number().int().min(1).parse(revision)))
  handle('layouts:account-default:set',(_e,raw:unknown)=>{
    const input=z.object({accountId:z.string().uuid(),platform:z.enum(['wechat','xiaohongshu','web']),themeId:z.string().trim().min(1).max(60),customCss:z.string().max(20_000).optional(),styleConfig:layoutStyleConfigSchema.optional(),expectedVersionId:z.string().uuid().nullable().optional()}).parse(raw)
    if(input.themeId!=='custom'&&!listLayoutThemes().some((theme)=>theme.id===input.themeId))throw new Error('排版主题不存在')
    return database.setAccountLayoutDefault(input)
  })
  handle('layouts:create',(_e,raw:unknown)=>{
    const input=z.object({articleId:z.string().uuid(),platform:z.enum(['wechat','xiaohongshu','web']),themeId:z.string().trim().min(1).max(60).optional(),customCss:z.string().max(20_000).optional(),styleConfig:layoutStyleConfigSchema.optional(),plan:layoutPlanSchema.optional()}).parse(raw)
    const context = { operation: randomUUID(), phase: 'layout', stage: 'layout' } as const
    recordDiagnostic({ ...context, outcome: 'started' })
    try {
      const result = articleLayoutService.create(input)
      recordDiagnostic({ ...context, outcome: 'completed', succeeded: 1, count: result.violations.length })
      return result
    } catch (error) {
      recordDiagnostic({ ...context, outcome: 'failed', code: 'LAYOUT_FAILED' })
      throw error
    }
  })
  handle('layouts:plan',(event,raw:unknown)=>{
    const input=z.object({articleId:z.string().uuid(),providerId:providerIdSchema,model:z.string().trim().min(1).max(160),userThemeId:z.string().trim().min(1).max(60).optional(),useSkill:z.boolean().optional()}).parse(raw)
    return runGeneration(event,'layouts',(signal)=>layoutPlanService.generate(input,undefined,signal))
  })
  handle('layouts:remove',(_e,id:string)=>database.removeArticleLayout(requireId(id)))
}

function requireId(value: string): string {
  if (!value || typeof value !== 'string') throw new Error('缺少有效 ID')
  return value
}
