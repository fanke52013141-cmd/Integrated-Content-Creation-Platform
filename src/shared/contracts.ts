export type ProviderProtocol = 'openai-compatible'
/**
 * 模型类型：同一供应商可同时挂文本、生图与搜索模型（free-creation 策略）。
 * 下拉按类型分流——文本环节只出现 text 模型，生图环节只出现 image 模型，
 * 搜索（豆包联网搜索）由素材搜索按 search 模型解析；
 * 缺省视为 text，兼容旧数据与旧调用方。
 */
export type ProviderModelKind = 'text' | 'image' | 'search'
/**
 * 接入方式：api = 常规 Base URL + API Key；dreamina-cli = 即梦本机 CLI
 * （OAuth 登录态由 CLI 持久化，无 Base URL / Key，按即梦会员额度计费）。
 */
export type ProviderAccessMode = 'api' | 'dreamina-cli'
export interface PromptModelBinding { providerId: string; modelId: string }

export interface PromptDefSummary {
  key: string
  title: string
  description: string
  activeContent: string
  /** 系统自动拼接的输出格式协议（只读展示） */
  protocol?: string
  modelBinding?: PromptModelBinding | null
  activeVersion: number
  versionCount: number
  importSource?: ContentImportSource
  updatedAt: string
}

export interface PromptVersionInfo {
  modelBinding?: PromptModelBinding | null
  id: string
  version: number
  content: string
  source: 'builtin' | 'user'
  note: string
  createdAt: string
}

export interface PromptDefBase {
  key: string
  title: string
  description: string
  template: string
  /** 系统锁定输出协议（自动拼接在业务要求尾部，用户不可破坏，防止 ParseError） */
  protocol?: string
  /** 兼容旧版用户自定义提示词的检测标记：若模板已含该标记则不重复拼接 protocol */
  protocolMarker?: string
}

export interface CapabilityFlags {
  chat: boolean
  jsonMode: boolean
  streaming: boolean
  vision: boolean
  image: boolean
}

export interface ProviderModel {
  id: string
  providerId: string
  modelId: string
  displayName: string
  /** 模型类型；缺省视为 text（旧数据兼容） */
  kind?: ProviderModelKind
  contextLimit?: number
  outputLimit?: number
  reasoningVariants: string[]
  /** 供应商专属请求参数，原样合并进对话请求体（如豆包的 {"thinking":{"type":"disabled"}}） */
  params?: Record<string, unknown>
  /** 单张生图成本（USD），供应商不回传账单时用于估算 */
  pricePerImage?: number
  isDefault: boolean
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface SaveProviderModelInput {
  id?: string
  modelId: string
  displayName: string
  /** 模型类型；缺省视为 text（旧调用方兼容） */
  kind?: ProviderModelKind
  contextLimit?: number
  outputLimit?: number
  reasoningVariants: string[]
  /** 供应商专属请求参数；不能覆盖 model / messages / stream */
  params?: Record<string, unknown>
  /** 单张生图成本（USD）；仅生图模型使用 */
  pricePerImage?: number
  isDefault: boolean
  enabled: boolean
}

export type ProviderTestStatus = 'success' | 'failure'
/** 连通性验证状态：与"配置已保存"严格区分，避免用已保存冒充已连通 */
export interface ProviderVerification {
  /** 是否已保存访问密钥 */
  configured: boolean
  /** 最近一次验证结果，undefined 表示从未验证 */
  lastTestStatus?: ProviderTestStatus
  lastTestAt?: string
  lastTestError?: string
  /** 密钥就绪 + 最近一次验证成功 + 之后配置未改动 */
  verified: boolean
  /** 验证成功之后又修改过配置，需要重新验证 */
  stale: boolean
  testedModel?: string
}

export interface ProviderSummary {
  id: string
  displayName: string
  protocol: ProviderProtocol
  /** 接入方式；缺省视为 api（Base URL + Key）。CLI 型供应商无 baseUrl / 密钥 */
  accessMode?: ProviderAccessMode
  baseUrl: string
  defaultModel: string
  enabled: boolean
  isRelay: boolean
  capabilities: CapabilityFlags
  models: ProviderModel[]
  /** CLI 型供应商没有密钥，凭 CLI 自身的登录态；其余供应商表示已保存密钥 */
  hasApiKey: boolean
  verification: ProviderVerification
  createdAt: string
  updatedAt: string
}

export interface SaveProviderInput {
  id?: string
  displayName: string
  protocol: ProviderProtocol
  accessMode?: ProviderAccessMode
  baseUrl: string
  defaultModel: string
  enabled: boolean
  isRelay: boolean
  capabilities: CapabilityFlags
  models: SaveProviderModelInput[]
  apiKey?: string
  expectedUpdatedAt?: string
}

export interface ProviderPreset {
  id: string
  displayName: string
  baseUrl: string
  defaultModel: string
  capabilities: CapabilityFlags
  /** 预设模型的默认请求参数（如豆包预设默认关闭思考） */
  modelParams?: Record<string, unknown>
  /** 预设默认模型的类型；生图专用预填 image、搜索预填 search，其余缺省 text */
  modelKind?: ProviderModelKind
  /** 接入方式；即梦走本机 CLI（无 Base URL / Key） */
  accessMode?: ProviderAccessMode
  /** CLI 预设一次带出的多个模型（文本/生图等类型在条目上声明） */
  models?: Array<{ modelId: string; displayName: string; kind: ProviderModelKind; isDefault?: boolean }>
}

export interface ProviderTestResult {
  ok: boolean
  latencyMs: number
  model?: string
  message: string
}

/** 保存前使用表单中的配置直接测试连接（不落库） */
export interface ProviderDraftTestInput {
  /** 已保存连接的 id；提供且未填写新密钥时复用已加密保存的密钥 */
  id?: string
  baseUrl: string
  apiKey?: string
  model?: string
  /** 探测通道：文本对话 / 生图端点 / 豆包搜索 / 即梦 CLI 状态（登录态与额度，不消耗额度） */
  mode?: 'chat' | 'image' | 'search' | 'cli'
}

/** 即梦 CLI 状态：不消耗额度，user_credit 同时用于登录态探测 */
export interface DreaminaStatus {
  /** 是否检测到 CLI 可执行文件 */
  installed: boolean
  /** 实际使用的 CLI 路径（找不到时为空） */
  cliPath: string
  /** 是否已登录（登录态由 CLI 持久化在本机） */
  loggedIn?: boolean
  /** 剩余额度 */
  totalCredit?: number
  /** 会员等级 */
  vipLevel?: string
  /** CLI 版本号 */
  version?: string
  /** 状态不可用时的说明（未安装 / 未登录等） */
  message?: string
}

/** 即梦 headless 登录的授权信息：浏览器打开授权链接，轮询 DreaminaStatus 直到 loggedIn */
export interface DreaminaLoginInfo {
  authUrl: string
  deviceCode?: string
  userCode?: string
}

/** 提交即梦生图任务后返回的提交句柄（用于续查） */
export interface DreaminaSubmitHandle {
  providerId: string
  model: string
  submitId: string
}

/** 单条模型调用日志（含测试连接产生的记录） */
export interface ModelCallLog {
  id: string
  providerId?: string
  model: string
  latencyMs: number
  promptTokens?: number
  completionTokens?: number
  success: boolean
  errorKind?: string
  errorMessage?: string
  /** 供应商回传的实际费用（USD），只有生图任务会带 */
  costUsd?: number
  createdAt: string
}

/** 批次 D：模型用量与成本账本汇总 */
export interface UsageLedgerModelRow {
  providerId?: string
  providerName: string
  model: string
  calls: number
  successCalls: number
  failedCalls: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  avgLatencyMs: number
  recordedCostUsd: number
}

export interface UsageLedgerStageRow {
  domain: GenerationDomain
  totalTasks: number
  completedTasks: number
  failedTasks: number
}

export interface UsageLedgerDayRow {
  date: string
  calls: number
  totalTokens: number
  recordedCostUsd: number
}

export interface UsageLedgerSummary {
  days: number
  since: string
  totals: {
    calls: number
    successCalls: number
    failedCalls: number
    promptTokens: number
    completionTokens: number
    totalTokens: number
    avgLatencyMs: number
    recordedCostUsd: number
  }
  byModel: UsageLedgerModelRow[]
  byStage: UsageLedgerStageRow[]
  daily: UsageLedgerDayRow[]
}

/**
 * 搜索服务摘要：由「搜索类型」供应商派生（旧 search_services 单例已并入供应商体系），
 * 供素材页横幅判断是否已配置；id 保留 'doubao-custom' 以兼容既有展示。
 */
export interface SearchServiceSummary {
  id: 'doubao-custom'
  displayName: string
  enabled: boolean
  hasApiKey: boolean
  /** 最近一次「测试连接」的结果；与「已保存」分开，避免用已配置冒充可用 */
  lastTestStatus?: 'success' | 'failure'
  lastTestAt?: string
  lastTestError?: string
  updatedAt: string
}

export type AccountStatus = 'draft' | 'locked'

/** 字段来源标注（借鉴 Easel 画像的「可审计来源」） */
export type AccountFieldSource = 'user' | 'ai' | 'restore'

export interface AccountField {
  id: string
  name: string
  value: string
  isDefault: boolean
  /** 该字段值的来源；缺省视为 user */
  source?: AccountFieldSource
}

/** 偏好红线（全阶段强制注入生成 prompt） */
export type AccountRedlineKind = 'do' | 'dont' | 'compliance'

export interface AccountRedline {
  id: string
  profileId: string
  kind: AccountRedlineKind
  content: string
  createdAt: string
}

/** 账号在各平台的身份绑定（画像 × 平台 × 账号名） */
export interface AccountPlatformBinding {
  id: string
  profileId: string
  platform: string
  handle: string
  note: string
  createdAt: string
}

/** 账号长期记忆条目（append-only + 内容哈希去重） */
export interface AccountMemory {
  id: string
  profileId: string
  memoryDate: string
  source: string
  insight: string
  action: string
  createdAt: string
}

export interface AddAccountMemoryResult {
  memory: AccountMemory | null
  created: boolean
}

/** 账号标杆样文（Few-Shot 语感参考，仅学风格不复用事实） */
export interface AccountStyleSample {
  id: string
  profileId: string
  title: string
  excerpt: string
  tag: string
  note: string
  enabled: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface SaveAccountStyleSampleInput {
  id?: string
  profileId: string
  title: string
  excerpt: string
  tag?: string
  note?: string
  enabled?: boolean
  sortOrder?: number
}

export interface WizardAnswer {
  questionId: string
  question: string
  answer: string
}

export interface AccountVersion {
  id: string
  profileId: string
  versionNumber: number
  source: 'ai' | 'manual' | 'restore'
  providerId?: string
  model?: string
  fields: AccountField[]
  wizardAnswers: WizardAnswer[]
  createdAt: string
}

export interface AccountProfileSummary {
  id: string
  name: string
  intro: string
  domain: string
  status: AccountStatus
  isCurrent: boolean
  versionCount: number
  /** 定位完整度：非空默认字段占比（0-100） */
  completeness: number
  importSource?: ContentImportSource
  createdAt: string
  updatedAt: string
}

export interface AccountProfile extends AccountProfileSummary {
  currentVersionId: string
  fields: AccountField[]
  wizardAnswers: WizardAnswer[]
  versions: AccountVersion[]
  redlines: AccountRedline[]
  platformAccounts: AccountPlatformBinding[]
  memories: AccountMemory[]
  styleSamples: AccountStyleSample[]
}

export interface GenerateAccountInput {
  providerId?: string
  model?: string
  answers: WizardAnswer[]
  extraContext?: string
}

export interface GenerateAccountResult {
  fields: AccountField[]
  providerId: string
  model: string
  rawContent: string
  latencyMs: number
}

export interface SaveAccountInput {
  initialLayoutThemeId?: string
  id?: string
  /** 向导续写时只允许更新自己的草稿基线，防止覆盖退出后另行编辑的版本。 */
  expectedDraftVersionId?: string
  /** 首次保存前持久化的定位草稿版本号；确认回包丢失后同一请求可以安全重放。 */
  createDraftVersionId?: string
  fields: AccountField[]
  wizardAnswers: WizardAnswer[]
  status: AccountStatus
  source: 'ai' | 'manual' | 'restore'
  providerId?: string
  model?: string
}

export interface LayoutCollection {
  id: string
  name: string
  templateId: string | null
}

export interface RestoreVersionInput {
  profileId: string
  versionId: string
}

export interface AddAccountRedlineInput {
  profileId: string
  kind: AccountRedlineKind
  content: string
}

export interface AddAccountPlatformInput {
  profileId: string
  platform: string
  handle: string
  note?: string
}

export interface AddAccountMemoryInput {
  profileId: string
  insight: string
  action?: string
  /** 来源标签，如「发布复盘」「用户自述」 */
  source?: string
  /** 记忆所属日期，缺省今天 */
  memoryDate?: string
}

export interface ArtifactReference {
  id: string
  sourceType: string
  sourceId: string
  sourceVersionId: string
  sourceStatusSnapshot: AccountStatus
  targetType: string
  targetId: string
  createdAt: string
}

export interface CreateArtifactReferenceInput {
  sourceType: string
  sourceId: string
  sourceVersionId: string
  sourceStatusSnapshot: AccountStatus
  targetType: string
  targetId: string
}

export type HotServiceState = 'starting' | 'ready' | 'error'

export interface HotServiceStatus {
  mode: 'embedded'
  state: HotServiceState
  version: string
  routeCount: number
  warning?: string
}

export interface HotSource {
  id: string
  path: string
  displayName: string
}

export interface HotItem {
  id: string
  title: string
  desc: string
  pic?: string
  url: string
  source: string
  sourceTitle: string
  subtitle: string
  updateTime: string
  hotValue?: string
  rank: number
  /** 黑马标记：排名较 90 分钟~48 小时前的快照跃升 ≥10 位（确定性计算，非模型预测） */
  surging?: boolean
  rawJson: string
}

export interface HotSourceResult {
  source: HotSource
  status: 'ready' | 'error'
  subtitle: string
  updateTime: string
  items: HotItem[]
  error?: string
}

export interface HotspotBootstrap {
  service: HotServiceStatus
  sources: HotSource[]
  preferences: HotSourcePreference[]
}

export interface HotSourcePreference {
  sourceId: string
  hidden: boolean
  sortOrder: number
  updatedAt: string
}

export interface SaveHotSourcePreferencesInput {
  preferences: Array<{
    sourceId: string
    hidden: boolean
    sortOrder: number
  }>
}

/** 热点收藏标签：用户自定义（预置「待选题/已用」，可重命名/删除/新增，见 hot_labels 表与 v4 迁移） */
export type HotFavoriteTag = string
export interface HotLabel { id: string; name: string; sortOrder: number }
export type HotFavoriteStatus = 'active' | 'archived'

export interface HotFavorite {
  id: string
  hotItem: HotItem
  tags: HotFavoriteTag[]
  accountId?: string
  status: HotFavoriteStatus
  importSource?: ContentImportSource
  createdAt: string
}

export interface AddHotFavoriteInput {
  hotItem: HotItem
  accountId?: string
  tags?: HotFavoriteTag[]
}

export interface AddHotFavoriteResult {
  favorite: HotFavorite
  created: boolean
}

export interface WeiboSessionStatus {
  configured: boolean
  updatedAt?: string
}

export interface UpdateHotFavoriteTagsInput {
  id: string
  tags: HotFavoriteTag[]
}

export type HotspotFit = 'high' | 'medium' | 'low'

export interface FilterHotspotsInput {
  accountId: string
  /** 补评继续使用原结果的账号定位版本；不允许静默改用新版。 */
  expectedAccountVersionId?: string
  providerId: string
  model: string
  items: HotItem[]
}

export interface HotspotFilterAssessment {
  hotItem: HotItem
  fit: HotspotFit
  reason: string
  angle: string
}

/** 未评估不等于低契合，只能交给人工或明确补评。 */
export interface HotspotFilterGap {
  hotItem: HotItem
  issue: 'missing' | 'invalid' | 'duplicate' | 'ambiguous' | 'format' | 'truncated' | 'blocked' | 'request' | 'not-run'
}

export interface FilterHotspotsResult {
  accountId: string
  accountVersionId: string
  providerId: string
  model: string
  latencyMs: number
  assessments: HotspotFilterAssessment[]
  unassessed: HotspotFilterGap[]
}

export type TopicStatus = 'draft' | 'locked'
export type TopicVersionSource = 'ai' | 'manual' | 'restore'

export interface TopicSchemaField {
  id: string
  name: string
  required: boolean
  sortOrder: number
}

/** 选题三维评估（借鉴 wewrite 的评分选题）：模型输出，旧数据/旧提示词版本可能缺失 */
export interface TopicAssessment {
  /** 吸引力：点击欲望 */
  appeal: number
  /** 差异化：与常见同题角度的区分度 */
  differentiation: number
  /** 可行性：素材获取与事实核验成本 */
  feasibility: number
  /** 一句话说明扣分主因 */
  reason: string
}

export interface TopicVersion {
  id: string
  topicId: string
  versionNumber: number
  source: TopicVersionSource
  providerId?: string
  model?: string
  fields: Record<string, string>
  assessment?: TopicAssessment
  createdAt: string
}

export interface Topic {
  id: string
  seedKeyword: string
  accountIds: string[]
  relatedHotIds: string[]
  status: TopicStatus
  isInLibrary: boolean
  currentVersionId: string
  versionCount: number
  fields: Record<string, string>
  providerId?: string
  model?: string
  /** 当前版本的三维评估；仅 AI 生成且模型按新提示词输出时存在 */
  assessment?: TopicAssessment
  /** 最近一次外部导入的来源；本应用生成/手动新建时为空 */
  importSource?: ContentImportSource
  createdAt: string
  updatedAt: string
  versions: TopicVersion[]
  references: ArtifactReference[]
}

export interface SaveTopicInput {
  id?: string
  seedKeyword: string
  accountIds: string[]
  relatedHotIds: string[]
  status: TopicStatus
  source: TopicVersionSource
  fields: Record<string, string>
  providerId?: string
  model?: string
  assessment?: TopicAssessment
}

export interface MaterialFragment { id: string; materialId: string; versionId: string; title: string; sourceUrl?: string; start: number; end: number; text: string }
export interface MaterialContext { fragments: MaterialFragment[]; totalChars: number; usedChars: number; omittedChars: number; text: string }

export interface GenerateTopicsInput {
  /** 账号池（PRD §4.4）：全部须为已锁定账号；空数组/缺省 = 通用创作 */
  accountIds?: string[]
  providerId: string
  model: string
  /** 关键词池（PRD §4.4）：1~10 个，与账号池轮询或穷举组合 */
  seedKeywords: string[]
  /** 分配模式：round-robin 轮询（默认）/ exhaustive 账号×关键词笛卡尔积穷举 */
  mode?: 'round-robin' | 'exhaustive'
  relatedHotFavoriteIds: string[]
  count: number
}

export interface GenerateTopicsResult {
  topics: Topic[]
  /** 失败项携带当次的账号/关键词分配，供「重试这一条」原位重跑 */
  failed: Array<{ index: number; message: string; taskId?: string; accountId?: string; seedKeyword?: string }>
}

/** 单条重试：按失败项当时的分配重新生成一个选题 */
export interface RetryTopicInput { providerId: string; model: string; accountId?: string; seedKeyword: string; relatedHotFavoriteIds: string[] }

export type MaterialKind = 'web' | 'image' | 'text'
export type MaterialOrigin = 'doubao_web' | 'doubao_image' | 'manual_text' | 'file_upload'

export interface Material {
  id: string
  kind: MaterialKind
  origin: MaterialOrigin
  /** 文件及抓取网页有独立全文，不能当作可改写的手动文字。 */
  hasDocument?: boolean
  externalId?: string
  title: string
  summary: string
  sourceUrl?: string
  sourceName?: string
  sourceNote?: string
  query?: string
  relatedTopicId?: string
  publishedAt?: string
  authority?: string
  relevanceScore?: number
  imageUrl?: string
  imageWidth?: number
  imageHeight?: number
  imageShape?: string
  watermark?: string
  createdAt: string
  updatedAt: string
}

export interface SaveManualMaterialInput {
  title: string
  summary: string
  sourceUrl?: string
  sourceNote?: string
  relatedTopicId?: string
}

export interface MaterialSearchInput {
  query: string
  type: 'web' | 'image'
  count?: number
  timeRange?: 'OneDay' | 'OneWeek' | 'OneMonth' | 'OneYear' | string
  sites?: string
  authorityOnly?: boolean
}

export interface MaterialSearchWebResult {
  id: string
  title: string
  summary: string
  snippet: string
  sourceUrl: string
  sourceName?: string
  publishedAt?: string
  authority?: string
  relevanceScore?: number
}

export interface MaterialSearchImageResult {
  id: string
  title: string
  sourceUrl: string
  sourceName?: string
  publishedAt?: string
  imageUrl: string
  imageWidth?: number
  imageHeight?: number
  imageShape?: string
  watermark?: string
}

export interface MaterialSearchResult {
  query: string
  type: 'web' | 'image'
  results: MaterialSearchWebResult[] | MaterialSearchImageResult[]
  latencyMs: number
  requestId?: string
  logId?: string
}

export interface AddSearchMaterialInput {
  result: MaterialSearchWebResult | MaterialSearchImageResult
  query: string
  relatedTopicId?: string
}

/** 上传文档作为素材（本地解析，txt/md/pdf/docx） */
export interface AddFileMaterialInput {
  fileName: string
  data: ArrayBuffer
  relatedTopicId?: string
}

export type FrameworkStatus = 'draft' | 'locked'
export interface FrameworkTemplate { id: string; name: string; sections: string[]; isDefault: boolean; isSystem: boolean; createdAt: string; updatedAt: string }
export interface FrameworkSection { name: string; content: string }
export interface Framework { id: string; topicId?: string; accountId?: string; materialIds: string[]; templateId?: string; manualTopic: string; status: FrameworkStatus; currentVersionId: string; isCurrent: boolean; versionCount: number; sections: FrameworkSection[]; rawXml: string; providerId?: string; model?: string; importSource?: ContentImportSource; createdAt: string; updatedAt: string; references: ArtifactReference[] }
/** 框架历史版本快照（倒序；载入后保存即成为新版本） */
export interface FrameworkVersion { id: string; versionNumber: number; providerId?: string; model?: string; sections: FrameworkSection[]; createdAt: string }
/** 多轮交互 Skill 单轮执行轨迹（透明展示挑刺/工具检查/自动修正过程） */
export interface SkillRoundTrace {
  round: number
  phase: string
  summary: string
  issuesFound?: number
  improved?: boolean
}

export interface GenerateFrameworksInput { topicId?: string; accountId?: string; materialIds: string[]; templateId: string; manualTopic?: string; providerId: string; model: string; count: number; /** 深度预研：先用搜索模型抓取选题相关公开资料注入框架生成（借鉴 STORM 多视角提问），无搜索配置时自动跳过 */ research?: boolean; /** 多轮对抗查证 Skill：初版骨架 → 质疑挑刺与素材核验 → 重构框架 */ useSkill?: boolean }
export interface FrameworkResearchStatus {
  status: 'used' | 'skipped' | 'disabled' | 'empty' | 'failed'
  count: number
  message: string
}
export interface GenerateFrameworksResult { frameworks: Framework[]; failed: Array<{ index: number; message: string; taskId?: string }>; research?: FrameworkResearchStatus; skillTrace?: SkillRoundTrace[] }
/** 框架单条重试：沿用失败项当时的完整输入重新生成一个候选 */
export interface RetryFrameworkInput { topicId?: string; accountId?: string; materialIds: string[]; templateId: string; manualTopic?: string; providerId: string; model: string; research?: boolean; useSkill?: boolean }
export interface SaveFrameworkInput { id?: string; topicId?: string; accountId?: string; materialIds: string[]; templateId?: string; manualTopic: string; status: FrameworkStatus; sections: FrameworkSection[]; providerId?: string; model?: string }
export interface SaveFrameworkTemplateInput { id?: string; name: string; sections: string[]; isDefault: boolean }

export type ArticleStatus = 'draft' | 'locked'
export type ArticleVersionSource = 'generate' | 'revise' | 'manual' | 'restore'
export interface ArticleVersion { id: string; articleId: string; versionNumber: number; source: ArticleVersionSource; instruction?: string; providerId?: string; model?: string; label?: string; rawMarkdown: string; createdAt: string }
export interface Article { id: string; reviewCandidateOf?: { articleId: string; taskId: string }; frameworkId?: string; accountId?: string; materialIds: string[]; manualOutline: string; status: ArticleStatus; currentVersionId: string; versionCount: number; rawMarkdown: string; providerId?: string; model?: string; importSource?: ContentImportSource; createdAt: string; updatedAt: string; versions: ArticleVersion[]; references: ArtifactReference[] }
export type AccountSelection = { mode: 'inherit' } | { mode: 'none' } | { mode: 'specific'; accountId: string }
export interface GenerateArticlesInput { frameworkId?: string; accountId?: string; accountSelection?: AccountSelection; materialIds: string[]; manualOutline?: string; providerId: string; model: string; count: number; /** 文风体检自动修正：候选生成后执行"体检→按意见改写→复检"循环（上限 2 轮，防退化），轨迹写入生成结果消息 */ polish?: boolean }
export interface GenerateArticlesResult { articles: Article[]; failed: Array<{ index: number; message: string }>; requestId?: string }
export interface ReviseArticleInput { articleId: string; revisionMode: 'new-version' | 'new-candidates'; instruction: string; alignFramework: boolean; providerId: string; model: string; count: number; baseMarkdown?: string; expectedVersionId?: string; draftRevision?: number }
export interface ReviseArticleResult extends GenerateArticlesResult {}
export interface ReviseSelectionInput { articleId: string; baseMarkdown?: string; selectionStart: number; selectionEnd: number; instruction: string; providerId: string; model: string }
export interface ReviseSelectionResult { originalText: string; revisedText: string; providerId: string; model: string; latencyMs: number }
export interface TitleCandidate { text: string; style: string; reason: string }
export interface GenerateTitlesDigestInput { articleId: string; baseMarkdown?: string; providerId: string; model: string }
export interface GenerateTitlesDigestResult { titles: TitleCandidate[]; digest: string; providerId: string; model: string; latencyMs: number }
export type ContentCompletion = 'complete' | 'truncated' | 'interrupted' | 'blocked' | 'unverified' | 'invalid'
export interface CreationResult { index: number; status: 'pending' | 'running' | 'succeeded' | 'failed'; content: string; completion?: ContentCompletion; message: string; articleId?: string }
export interface CreationRequest { id: string; kind: 'generate' | 'revise'; articleId?: string; title: string; createdAt: string; results: CreationResult[] }
export interface SaveArticleInput { id?: string; frameworkId?: string; accountId?: string; materialIds: string[]; manualOutline: string; status: ArticleStatus; rawMarkdown: string; source: ArticleVersionSource; instruction?: string; providerId?: string; model?: string; expectedVersionId?: string; draftRevision?: number }
export interface WorkDraft { articleId: string; baseVersionId: string; content: string; revision: number; updatedAt: string }
export interface SaveWorkDraftInput { articleId: string; baseVersionId: string; content: string; expectedRevision?: number }
export type ArticleSummary = Omit<Article, 'versions' | 'references' | 'rawMarkdown'> & { title: string; draftTitle?: string; excerpt: string; hasWorkDraft: boolean; layoutStale: boolean; publicationStatus?: PublicationStatus }
export interface ArticleListQuery { offset?: number; limit?: number; search?: string; status?: ArticleStatus; accountId?: string; dirtyOnly?: boolean }
export interface ArticleListResult { items: ArticleSummary[]; total: number }
export interface RestoreArticleVersionInput { articleId: string; versionId: string }
export interface RenameArticleVersionInput { articleId: string; versionId: string; label: string }
export type ReviewSeverity = 'high' | 'medium' | 'low'
export interface ReviewRole { id: string; name: string; systemPrompt: string; providerId?: string; model?: string; extractionTag: string; extractionOccurrence: 'first' | 'last'; dimensions: string[]; sortOrder: number; createdAt: string; updatedAt: string }
export interface ReviewProblem { id: string; position: string; severity: ReviewSeverity; issue: string; suggestion: string; adopted: boolean; isManual: boolean; reviewKind?: 'fact' | 'style'; anchor?: string; evidence?: { status: 'source-matched' | 'unverified'; fragmentId?: string; title?: string; sourceUrl?: string; excerpt?: string } }
export interface ReviewOpinion { id: string; taskId: string; roleId?: string; roleName: string; providerId?: string; model?: string; dimensions: string[]; problems: ReviewProblem[]; overallSuggestion: string; rawXml: string; extractionMatched: boolean; createdAt: string }
export type ReviewTaskStatus = 'running' | 'completed' | 'partial' | 'failed' | 'applied'
export interface ReviewFailure {
  roleId: string
  roleName: string
  message: string
  /** 已确认成功的部分保留，只重跑失败角色剩余的正文段。 */
  recovery?: { missing: Array<1 | 2>; signature: string }
}
export interface ReviewTask { id: string; articleId: string; candidateIds?: string[]; articleVersionId: string; articleVersionNumber: number; roleIds: string[]; status: ReviewTaskStatus; failures: ReviewFailure[]; importSource?: ContentImportSource; createdAt: string; updatedAt: string; opinions: ReviewOpinion[] }
export interface SaveReviewRoleInput { id?: string; name: string; systemPrompt: string; providerId?: string; model?: string; extractionTag: string; extractionOccurrence: 'first' | 'last'; dimensions: string[]; sortOrder: number }
export interface StartReviewInput { articleId: string; retryTaskId?: string; roleIds: string[]; fallbackProviderId: string; fallbackModel: string }
export interface StartReviewResult {
  task: ReviewTask
  failed: ReviewFailure[]
  /** 原任务会保留历史意见；本次补审的生成台账只统计新取得结果的角色。 */
  producedRoleIds?: string[]
}
export interface UpdateReviewProblemInput { id: string; position: string; severity: ReviewSeverity; issue: string; suggestion: string; adopted: boolean }
export type ManualReviewTarget =
  | { articleId: string; articleVersionId: string; taskId?: string }
  | { taskId: string; articleId?: never; articleVersionId?: never }
export type AddManualReviewProblemInput = ManualReviewTarget & {
  position: string; severity: ReviewSeverity; issue: string; suggestion: string; anchor?: string
}

export interface VisualCover { visual: string; prompt: string; overlayText: string }
export interface VisualPrompt { location: string; purpose: string; ratio: string; prompt: string; alt: string }
export interface VisualPack { id: string; kind?: 'manual' | 'generated'; articleId: string; articleVersionId: string; articleStatusSnapshot: ArticleStatus; providerId?: string; model?: string; cover: VisualCover; inlineImages: VisualPrompt[]; releaseImages: VisualPrompt[]; rawXml: string; importSource?: ContentImportSource; createdAt: string }

/** 视觉包下的一张具体图片资产（AI 生成或本地导入） */
export type VisualAssetKind = 'cover' | 'inline' | 'release'
export interface VisualAsset {
  id: string
  packId: string
  kind: VisualAssetKind
  /** 槽位序号：cover 固定 0，inline/release 为第几张（0-based） */
  slot: number
  /** 生成/导入时使用的提示词 */
  prompt: string
  /** 相对图片目录的文件名，通过 moliu-asset:// 协议访问 */
  fileName: string
  /** 可直接用于 <img src> 的地址 */
  url: string
  source: 'generated' | 'imported'
  providerId?: string
  model?: string
  size?: string
  /** 该张图的实际费用（USD），比例制任务可能在完成后才结算 */
  costUsd?: number
  /** true 表示费用是配置的单张成本估算，不是供应商回传的实际账单 */
  costEstimated?: boolean
  /** 供应商返回的远端图片 URL（通常 7 天有效），用于参考图编辑 */
  remoteUrl?: string
  /** 生成时是否要求透明背景；透明图作为改图参考图可能被供应商拒绝 */
  background?: 'transparent'
  /** 上传微信公众号素材库后回填的 media_id */
  wechatMediaId?: string
  wechatUploadedAt?: string
  createdAt: string
}
/** 生图质量档位（与 gpt-image-2 系列一致，默认 low） */
export type ImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** 生图分辨率档位；比例制供应商用它约束输出像素 */
export type ImageResolution = '1k' | '2k' | '4k'

export interface GenerateVisualAssetInput {
  packId: string
  kind: VisualAssetKind
  slot?: number
  prompt: string
  providerId: string
  model: string
  /** 目标比例，如 '16:9' / '21:9'。比例制供应商直接按它出图 */
  ratio?: string
  /** 兼容旧调用：像素尺寸会被换算成最接近的比例 */
  size?: string
  quality?: ImageQuality
  resolution?: ImageResolution
  /** 透明背景（贴纸 / 图标类素材） */
  background?: 'transparent'
}
/** 参考图编辑：imageUrl 必须是供应商服务端可访问的公网地址 */
export interface EditVisualAssetInput {
  resolution?: ImageResolution
  packId: string
  kind: VisualAssetKind
  slot?: number
  prompt: string
  providerId: string
  model: string
  /** 公网参考图地址；与 assetId 至少给一个 */
  imageUrl?: string
  /** 本地资产 id：没有公网地址时先上传再编辑 */
  assetId?: string
  ratio?: string
  quality?: ImageQuality
  background?: 'transparent'
}
/** 渲染层直接上传文件内容（沙箱下拿不到本地路径） */
export interface ImportVisualAssetDataInput { packId: string; kind: VisualAssetKind; slot?: number; prompt: string; fileName: string; data: ArrayBuffer }
export type LayoutPlatform = 'wechat' | 'xiaohongshu' | 'web'
/** 排版平台合规校验的一条结果。error 会在推送前硬拦截，warn 仅提示 */
export interface LayoutViolation {
  level: 'error' | 'warn'
  /** 规则标识，便于测试与批量定位 */
  rule: string
  message: string
  /** 面向用户的修复建议 */
  hint?: string
}
/** 稿件的只读结构索引。行号为轻编排后 Markdown 的 0 基、左闭右开范围，不是跨版本写回锚点。 */
export interface LayoutStructureBlock {
  id: string
  kind: 'title' | 'heading' | 'paragraph' | 'quote' | 'list' | 'item' | 'table' | 'code' | 'divider'
    | 'image' | 'callout' | 'lead' | 'hero' | 'toc' | 'sectionNumbers' | 'raw'
  lines: [number, number]
  level?: number
  role?: 'tip' | 'key' | 'warn' | 'note' | 'ok'
  /** 仅有序列表有起始编号；位置本身也区分重复段落。 */
  start?: number
  rows?: number
  columns?: number
  /** 附着于当前块，按出现顺序排列。无自定义图注时沿用 alt；不保存二进制或远程 URL。 */
  images?: Array<{ source: 'asset' | 'embedded' | 'external'; assetFileName?: string; alt?: string; caption?: string }>
  children?: LayoutStructureBlock[]
}
export interface LayoutStructureSnapshot {
  version: 1
  articleVersionId: string
  blocks: LayoutStructureBlock[]
  warnings?: LayoutViolation[]
}
export interface ArticleLayout { id: string; articleId: string; articleVersionId: string; articleStatusSnapshot: ArticleStatus; platform: LayoutPlatform; title: string; html: string; plainText: string; themeId?: string; layoutVersionId?: string; layoutConfigSnapshot?: { themeId: string; customCss?: string; styleConfig?: LayoutStyleConfig; plan?: LayoutPlan; structure?: LayoutStructureSnapshot }; renderEngineVersion?: string; importSource?: ContentImportSource; createdAt: string }
/** 生成排版稿的返回值：附带平台合规校验结果，供界面提示 */
export type CreateArticleLayoutResult = ArticleLayout & { violations?: LayoutViolation[] }
export interface CreateArticleLayoutInput {
  articleId: string
  platform: LayoutPlatform
  /** 提交实时预览时防止跨窗口、跨版本套用过期内容；旧调用方可不传。 */
  expectedArticleVersionId?: string
  expectedLayoutVersionId?: string | null
  themeId?: string
  styleConfig?: LayoutStyleConfig
  /** 主题追加 CSS，建议选择器以 .mly-body 开头；显式空串可清除继承。 */
  customCss?: string
  /** 轻编排：渲染前按锚点插图、添加导读与结尾互动语，不改动文章源稿。 */
  plan?: LayoutPlan
}

/**
 * 排版方案的一条配图插入点：AI 基于当前成稿语义推导的落位，用户可在界面改锚点后再生效。
 * 锚点以「正文段落」计（不含 H1 标题行），按顶层块划分，与配图工作台的 blockIndex 口径一致。
 */
export interface LayoutPlanInsertion {
  /** 相对图片目录的文件名（与配图资产一致，渲染为 moliu-asset:// 引用） */
  assetFileName: string
  anchor: 'leading' | 'after-paragraph' | 'before-ending'
  /** anchor='after-paragraph' 时的段落序号（1-based，不含标题） */
  paragraph?: number
  /** 该图在这个位置的作用说明（人审参考） */
  note: string
  /** 图片替代文本 */
  alt: string
}

/** AI 排版方案（PRD-排版AI §4.1 轻编排产物）。各字段均可缺省：缺什么就当「无此项」处理 */
export const LAYOUT_ANNOTATION_KINDS = ['lead', 'key', 'tip', 'warn', 'note', 'ok', 'hero'] as const
export interface LayoutParagraphAnnotation {
  startLine: number
  kind: typeof LAYOUT_ANNOTATION_KINDS[number]
  /** 智能标注随原稿版本、行号、段落内容产生的定位码。旧版/手工项可省略。 */
  anchor?: string
}

export interface LayoutPlan {
  insertions: LayoutPlanInsertion[]
  recommendedThemeId?: string
  recommendedReason?: string
  coverAssetFileName?: string
  /** 文首导读（渲染为引用块，不触碰正文） */
  leadIn?: string
  /** 文末互动语（渲染为普通段落） */
  closing?: string
  annotations?: {
    articleVersionId: string
    items: LayoutParagraphAnnotation[]
    /** 用户明确恢复为正文的段落，同版再次请求时不重新标注。 */
    ignoredStartLines?: number[]
  }
}

export interface GenerateLayoutPlanInput {
  articleId: string
  /** 公众号快捷预览：只提议现有段落的类型，不生成插图、文案或模板。 */
  semanticOnly?: boolean
  /** 只需发送未处理的普通段落。 */
  excludeStartLines?: number[]
  expectedArticleVersionId?: string
  platform?: 'wechat' | 'web'
  /** 工作台显示的唯一绑定。主进程必须重新核对，不能回退到其他供应商。 */
  providerId: string
  model: string
  userThemeId?: string
  /** 默认只生成一轮；仅在用户明确选择后，发现问题可再修正最多两轮。 */
  useSkill?: boolean
}
/** 生成排版方案的结果：extractionMatched=false 时 plan 为空方案，界面提示人工模式 */
export interface GenerateLayoutPlanResult {
  semanticOnly?: true
  suggestedAnnotations?: LayoutPlan['annotations']
  plan: LayoutPlan
  extractionMatched: boolean
  /** 解析告警（锚点越界收敛、未知图片已丢弃等），界面如实展示 */
  warnings: string[]
  /** 当前正文段落总数（不含标题），锚点编辑下拉的范围依据 */
  paragraphCount: number
  /** 参与本次规划的候选图片资产 */
  assetOptions: Array<{ fileName: string; kind: 'cover' | 'inline'; alt: string }>
  /** 开启排版多轮 Skill 时的检查与修正轨迹 */
  skillTrace?: SkillRoundTrace[]
}
/**
 * 文章类型。用于「按内容类型选主题」——用户不该面对 5 个色块盲选，
 * 而应该选"我要写教程"然后得到适合教程的主题。
 */
export type ArticleGenre = 'tutorial' | 'analysis' | 'narrative' | 'professional' | 'listicle'

/** 排版主题元信息（完整 CSS 在主进程，不经IPC 传输） */
export interface LayoutThemeInfo {
  id: string
  name: string
  description: string
  accent: string
  /** 适合的文章类型，用于按类型推荐与分组 */
  suitedFor: ArticleGenre[]
  /** 视觉性格一句话，帮助用户在相似主题间区分 */
  personality: string
  /** 主题预览底色；仅用于主题画廊，不参与最终排版 */
  surface?: string
}
export type LayoutTemplateSection = 'brandHeader' | 'title' | 'body' | 'references' | 'brandFooter'

export interface LayoutStyleConfig {
  bodyFontSize?: number
  bodyLineHeight?: number
  paragraphSpacing?: number
  paragraphFirstLineIndent?: boolean
  bodyFontFamily?: 'system' | 'serif'
  heading2FontSize?: number
  heading3FontSize?: number
  heading2Variant?: 'accent-bar' | 'underline' | 'filled'
  quoteVariant?: 'bar' | 'card' | 'plain'
  imageRadius?: number
  imageCaptionFontSize?: number
  accentColor?: string
  textColor?: string
  showTitleInBody?: boolean
  brandHeaderText?: string
  brandFooterText?: string
  sectionOrder?: LayoutTemplateSection[]
  calloutVariant?: 'tag' | 'outline' | 'tinted'
}
export interface AccountLayoutVersion { id: string; accountId: string; platform: LayoutPlatform; versionNumber: number; themeId: string; customCss?: string; styleConfig: LayoutStyleConfig; createdAt: string; updatedAt: string }

export interface AccountLayoutTemplate {
  id: string
  accountId: string
  name: string
  themeId: string
  customCss?: string
  styleConfig: LayoutStyleConfig
  revision: number
  updatedAt: string
}

export type SaveAccountLayoutTemplateInput = Pick<AccountLayoutTemplate, 'accountId' | 'name' | 'themeId' | 'customCss' | 'styleConfig'> &
  ({ id?: never; expectedRevision?: never } | { id: string; expectedRevision: number })
export interface SetAccountLayoutDefaultInput { accountId: string; platform: LayoutPlatform; themeId: string; styleConfig?: LayoutStyleConfig; customCss?: string; expectedVersionId?: string | null }
export interface AccountLayoutDraft { accountId: string; platform: LayoutPlatform; themeId: string; styleConfig: LayoutStyleConfig; customCss?: string; baseVersionId: string | null; revision: number; updatedAt: string }
export interface SaveAccountLayoutDraftInput { accountId: string; platform: LayoutPlatform; themeId: string; styleConfig: LayoutStyleConfig; customCss?: string; baseVersionId: string | null; expectedRevision: number }
export interface LayoutPreviewSampleInput { platform: LayoutPlatform; themeId?: string; styleConfig?: LayoutStyleConfig; customCss?: string; sampleId?: import('./wechat-layout-samples.js').WechatLayoutSampleId }
export interface LayoutPreviewResult { title: string; html: string; plainText: string; themeId: string; violations?: LayoutViolation[] }
export interface LayoutPresetPackage { format: 'moliu-layout-preset'; schemaVersion: 1 | 2; exportedAt: string; themeId: string; styleConfig: LayoutStyleConfig; /** 内置主题的可移植 CSS 覆盖；v1 读取保留旧隐式值，v2 以空项继承主题 */ customCss?: string }
/** 文章类型的一键排版预设：选中类型即装配主题 + 样式 + 推荐组件 */
export interface LayoutGenrePreset {
  /** 推荐主题（与 recommendThemeForGenre 同源） */
  themeId: string
  /** 推荐样式微调；未列出的字段保持账号/默认值 */
  styleConfig: Partial<LayoutStyleConfig>
  /** 推荐组件（中文名，展示给用户，也作为 AI 排版的组件引导） */
  components: string[]
  /** 一句话理由：为什么这个类型适合这套版式 */
  reason: string
}
export interface LayoutGenreInfo { id: ArticleGenre; label: string; hint: string; preset: LayoutGenrePreset }
/** 排版主题元信息（完整 CSS 在主进程，不经 IPC 传输） */
export const CUSTOM_LAYOUT_THEME_ID = 'custom'
export interface WechatPublishChannel { id: 'wechat-official'; displayName: string; appId: string; enabled: boolean; hasAppSecret: boolean; updatedAt: string; lastTestStatus?: 'success' | 'failure'; lastTestAt?: string; lastTestError?: string }
export interface SaveWechatPublishChannelInput { appId: string; appSecret?: string; enabled: boolean }
export type PublicationStatus = 'draft' | 'published' | 'failed' | 'unknown'
/** 人工核对结论（resolveUnknown）；publishTask 是 freepublish 进行中任务的登记（publishId 供续查） */
export interface PublicationResolution { decision: 'received' | 'not-received' | 'unresolved' | 'not-published'; note: string; checkedAt: string; remoteId?: string; kind?: 'manual'; publishTask?: { publishId: string; checkedAt: string } }
export interface PublicationSnapshot { retryOf?: string; formBound?: boolean; appId: string; html: string; input: PushWechatDraftInput }
export interface Publication { id: string; articleId: string; articleVersionId: string; layoutId: string; channelId: 'wechat-official'; externalDraftId?: string; status: PublicationStatus; title: string; thumbMediaId: string; publishedUrl?: string; errorMessage?: string; retro?: PublicationRetro; /** 发表态消息 ID（msgid）：数据统计的键；当前链路只到草稿箱，待「发表」能力上线后回填 */ publishMsgid?: string; createdAt: string; updatedAt: string; snapshot?: PublicationSnapshot; resolution?: PublicationResolution; retryOf?: string }
export interface PublishDigestVersion { digestSource?: 'auto' | 'manual'; digestVersionId?: string }
export interface PushWechatDraftInput extends PublishDigestVersion { articleId: string; layoutId: string; thumbMediaId?: string; coverAssetId?: string; author?: string; digest?: string; contentSourceUrl?: string; appId?: string; publishTitle?: string; publishTitleVersionId?: string }
export interface PublishFormDraft extends PublishDigestVersion { articleId: string; layoutId: string; appId: string; coverAssetId: string; thumbMediaId: string; author: string; digest: string; contentSourceUrl: string; importSource?: ContentImportSource; publishTitle?: string; publishTitleVersionId?: string }
export interface DeliveryCheck { ready: boolean; issues: string[]; localImageCount: number; title: string; articleVersionNumber: number; appId: string }
export interface UpdatePublicationInput { id: string; status: 'published'; publishedUrl: string }
/** 发布复盘：人工记录「目标 / 结果 / 经验」，用来喂给账号记忆 */
export interface PublicationMetrics { reads?: number; shares?: number; followers?: number; conversions?: number; cutoff?: string }
export interface PublicationRetro { metrics?: PublicationMetrics; goal: string; result: string; lesson: string; updatedAt: string }
export interface SavePublicationRetroInput { metrics?: PublicationMetrics; id: string; goal: string; result: string; lesson: string }

export interface AppBootstrap {
  providers: ProviderSummary[]
  searchService: SearchServiceSummary
  accounts: AccountProfileSummary[]
  currentAccountId?: string
}

/** AI 文本生成流式事件（逐 token 推送） */
export interface StreamEvent {
  /** start=开始生成, delta=增量文本, complete=单篇完成, error=失败 */
  phase: 'start' | 'delta' | 'complete' | 'error'
  /** 当前文章在批次中的序号（0-based） */
  index: number
  /** 批次总数 */
  total: number
  /** 增量文本（仅 phase=delta） */
  delta?: string
  /** 错误信息（仅 phase=error） */
  message?: string
}

/** AI 生成所属模块，主进程按此互斥与记台账 */
export type GenerationDomain =
  | 'account'
  | 'hotspot-filter'
  | 'topics'
  | 'frameworks'
  | 'articles'
  | 'reviews'
  | 'visuals'
  | 'layouts'

/** 模块中文标签：顶栏提示、跨页面通知与任务中心共用一份口径 */
export const GENERATION_DOMAIN_LABELS: Record<GenerationDomain, string> = {
  account: '账号定位',
  'hotspot-filter': '热点筛选',
  topics: '选题',
  frameworks: '框架',
  articles: '文章',
  reviews: '评审',
  visuals: '配图',
  layouts: '排版方案'
}

/** 生成任务生命周期事件（主进程广播，供全局任务指示使用） */
export interface GenerationEvent {
  id: string
  domain: GenerationDomain
  status: 'started' | 'done' | 'failed'
  outcome?: GenerationTask['status']
  retryOf?: GenerationTask['retryOf']
  message?: string
  at: string
}

/** 任务台账里的一条历史记录，跨页面与重启后仍可回看 */
export interface GenerationTask {
  id: string
  domain: GenerationDomain
  label: string
  status: 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'interrupted'
  detail: string
  startedAt: string
  finishedAt?: string
  articleId?: string
  resultIds?: string[]
  candidates?: Array<{ index: number; label: string; completed: boolean; message?: string; resultId?: string }>
  retryOf?: { taskId: string; index?: number }
  /** 本次执行的原始状态不变；所有未完成候选已由后续重试补齐。 */
  recovered?: boolean
}

/** 本地导出/备份的返回：path 为 null 表示用户取消 */
export interface LocalFileResult {
  path: string | null
}

/** 外部内容导入：第一阶段覆盖选题/框架/文章三个高频阶段。 */
export type ContentImportKind = 'account' | 'hot-item' | 'topic' | 'framework' | 'article' | 'review' | 'visual-plan' | 'publish-form' | 'prompt'
export type ContentImportFormat = 'json' | 'markdown' | 'csv' | 'docx' | 'html' | 'text'
export type PendingImportStage = 'review' | 'visual-plan' | 'publish-form'
export interface PendingImportDraft {
  id?: string
  name?: string
  body: string
  material: string
  articleId: string
  articleVersionId: string
  layoutId: string
}
export interface CompletePendingImport {
  stage: PendingImportStage
  draft: PendingImportDraft
  body: string
  materialToken: string
  replacePublishFields?: Record<string, string>
}
export interface CompletedPendingImport { articleId: string; layoutId: string; materialId: string }

export interface ContentImportSource {
  /** 来源工具/方式，例如 Notion、飞书、Word、文件导入、手动粘贴 */
  tool: string
  format: ContentImportFormat
  fileName?: string
  importedAt: string
}

export interface ContentImportPreviewItem {
  index: number
  title: string
  /** 选题/账号/热点/发布：字段映射结果 */
  fields?: Record<string, string>
  /** 框架：章节结构 */
  sections?: FrameworkSection[]
  /** 文章：Markdown 正文 */
  rawMarkdown?: string
  /** 热点：用于收藏的外部条目 */
  hotItem?: HotItem
  /** 评审：外部评审问题 */
  reviewProblems?: Array<{ position: string; severity: ReviewSeverity; issue: string; suggestion: string }>
  /** 配图：整套配图方案 */
  visualPlan?: { cover: VisualPack['cover']; inlineImages: VisualPack['inlineImages']; releaseImages: VisualPack['releaseImages'] }
  /** 配图表格中实际待导入的图片数量（不把二进制内容传到 renderer） */
  visualAssetCount?: number
  /** 同来源已存在时，指向已有条目 */
  existing?: { artifactId: string; title: string; versionId?: string }
  externalId?: string
  warnings: string[]
}

export interface ContentImportPreview {
  token: string
  kind: ContentImportKind
  source: ContentImportSource
  items: ContentImportPreviewItem[]
  /** 可映射的源字段（账号/选题/热点/评审/发布） */
  sourceFields: string[]
  errors: string[]
  warnings: string[]
}

export interface ContentImportAssociations {
  /** Import an external visual pack into the current four-stage workbench. */
  accountId?: string
  accountIds?: string[]
  topicId?: string
  frameworkId?: string
  /** 评审/配图/发布导入时的目标文章 */
  articleId?: string
  articleVersionId?: string
  /** 发布元数据导入时的目标排版稿 */
  layoutId?: string
}

export interface ContentImportCommitInput {
  token: string
  associations?: ContentImportAssociations
  /** create：始终新建；new-version：同来源命中时更新为已有条目的新版本 */
  mode?: 'create' | 'new-version'
  /** 源字段 → 目标字段；空值表示不导入该字段 */
  mapping?: Record<string, string>
  replacePublishFields?: Record<string, string>
  correctedArticleBodies?: Record<string, string>
}

export interface ContentImportResult {
  created: Array<{ id: string; title: string; versionId?: string }>
  failed: Array<{ index: number; message: string }>
  retryIndexes?: number[]
  source: ContentImportSource
}

export interface PickedImportFile {
  path: string
  name: string
  size: number
  format: ContentImportFormat
}

export interface MoliuApi {
  publishCards: import('./publish-cards.js').PublishCardsApi
  imports: {
    listPending(stage: PendingImportStage): Promise<PendingImportDraft[]>
    completePending(input: CompletePendingImport): Promise<CompletedPendingImport>
    getPending(stage: PendingImportStage): Promise<PendingImportDraft | null>
    savePending(stage: PendingImportStage, draft: PendingImportDraft | null): Promise<void>
    /** 主进程弹出文件选择框；只返回路径与元信息，不读取内容到 renderer */
    pickFile(input: { kind: ContentImportKind }): Promise<PickedImportFile | null>
    /** 解析文件或粘贴内容，返回预览；不落库 */
    preview(input: { kind: ContentImportKind; filePath?: string; content?: string; fileName?: string; format?: ContentImportFormat }): Promise<ContentImportPreview>
    /** 确认预览并落库；默认新建条目，不覆盖已有内容 */
    commit(input: ContentImportCommitInput): Promise<ContentImportResult>
    /** 下载当前阶段的标准 CSV / JSON 导入模板 */
    downloadTemplate(input: { kind: ContentImportKind }): Promise<LocalFileResult>
    /** 导出当前阶段的 JSON / Markdown；ids 省略时导出全部 */
    export(input: { kind: ContentImportKind; format: 'json' | 'markdown'; ids?: string[] }): Promise<LocalFileResult>
  }
  app: {
    readDiagnostics(operation?: string): Promise<import('./diagnostics.js').DiagnosticReport>
    exportDiagnostics(operation?: string): Promise<boolean>
    reportRendererError(): Promise<string>
    bootstrap(): Promise<AppBootstrap>
    getDataPath(): Promise<string>
    /** 受控打开系统浏览器：主进程只放行 http/https，渲染层不自建窗口 */
    openExternal(url: string): Promise<boolean>
    /** 导出成品到本地：Markdown 或图片内嵌的单文件 HTML，离线可读 */
    exportArticle(input: { articleId: string; format: 'markdown' | 'html'; targetDir?: string }): Promise<LocalFileResult>
    exportLayout(input: { layoutId: string; targetDir?: string }): Promise<LocalFileResult>
    /** 默认导出单张 375px 长图；小红书 pages 模式返回独立图文包目录和分页数。 */
    exportLayoutImage(input: { layoutId: string; targetDir?: string; mode?: 'long' | 'pages' }): Promise<LocalFileResult & { pageCount?: number }>
    exportLayoutPreset(input: Omit<LayoutPresetPackage, 'format' | 'schemaVersion' | 'exportedAt'>): Promise<LocalFileResult>
    importLayoutPreset(): Promise<LayoutPresetPackage | null>
    /** 整库备份：数据库快照 + 图片目录 + 校验清单 */
    createBackup(input?: { targetDir?: string }): Promise<{ path: string; checksum: string }>
    restoreBackup(input: { bundleDir: string; confirmed?: boolean }): Promise<{ restoredImages: number; needsConfirmation?: boolean; message?: string }>
    listBackups(): Promise<string[]>
    inspectBackup(input: { bundleDir: string }): Promise<{ createdAt?: string; articles?: number; images: number; credentialsIncluded: boolean }>
    exportPortableBackup(): Promise<LocalFileResult>
    selectPortableBackup(): Promise<{ bundleDir: string; summary: string } | null>
    getUsageLedger(days?: number): Promise<UsageLedgerSummary>
    /** 无缝重启应用以加载最新构建产物 */
    reloadApp(): Promise<void>
  }
  /** 主进程受控剪贴板：一次写入 HTML + 纯文本，粘贴到公众号编辑器时保留样式 */
  clipboard: {
    writeRichText(html: string, text: string): Promise<boolean>
    prepareLayout(layoutId: string, mode: 'wechat' | 'placeholders'): Promise<{ imageCount: number }>
  }
  /** 生成任务：按模块互斥、可取消，并提供全局生命周期事件与历史台账 */
  generation: {
    cancel(domain: GenerationDomain): Promise<{ cancelled: boolean }>
    active(): Promise<GenerationDomain[]>
    list(limit?: number): Promise<GenerationTask[]>
    retryCandidate(input: { taskId: string; index: number }): Promise<{ resultId: string }>
    /** 订阅生成任务 started/done/failed 事件（跨页面提示用） */
    events(callback: (event: GenerationEvent) => void): () => void
  }
  /** 应用设置：文本参考单价与各环节默认模型（存放在主进程，随数据库备份） */
  settings: {
    getTextPricing(): Promise<{ inputPerMillion: number; outputPerMillion: number }>
    saveTextPricing(input: { inputPerMillion: number; outputPerMillion: number }): Promise<void>
    /** 记录某环节当前生效的模型，供主进程（后续一键流水线）解析默认模型 */
    saveModelRoute(input: { stage: string; providerId: string; model: string }): Promise<void>
  }
  providers: {
    presets(): Promise<ProviderPreset[]>
    list(): Promise<ProviderSummary[]>
    save(input: SaveProviderInput): Promise<ProviderSummary>
    testAndSave(input: SaveProviderInput): Promise<ProviderSummary>
    remove(id: string): Promise<void>
    test(id: string): Promise<ProviderTestResult>
    /** 保存前用表单配置测试连接 */
    testDraft(input: ProviderDraftTestInput): Promise<ProviderTestResult>
    /** 查询模型调用日志；providerId 省略时返回全部 */
    logs(providerId?: string): Promise<ModelCallLog[]>
  }
  /** 即梦本机 CLI：登录态与额度由 CLI 持久化，应用不接触 token */
  dreamina: {
    /** CLI 安装与登录状态；不消耗额度 */
    status(): Promise<DreaminaStatus>
    /** headless 登录：返回授权链接/设备码，之后轮询 status 直到 loggedIn */
    login(): Promise<DreaminaLoginInfo>
  }
  writingSkills: {
    list(): Promise<WritingSkill[]>
    add(input: { name: string; content: string }): Promise<WritingSkill[]>
    remove(id: string): Promise<WritingSkill[]>
  }
  prompts: {
    list(): Promise<PromptDefSummary[]>
    listVersions(key: string): Promise<PromptVersionInfo[]>
    update(input: { key: string; content: string; note?: string; modelBinding?: PromptModelBinding | null }): Promise<number>
    restore(input: { key: string; version: number }): Promise<number>
    reset(key: string): Promise<number>
  }
  accounts: {
    list(): Promise<AccountProfileSummary[]>
    get(id: string): Promise<AccountProfile | null>
    generate(input: GenerateAccountInput): Promise<GenerateAccountResult>
    save(input: SaveAccountInput): Promise<AccountProfile>
    setCurrent(id: string): Promise<void>
    setLocked(id: string, locked: boolean): Promise<AccountProfile>
    restore(input: RestoreVersionInput): Promise<AccountProfile>
    remove(id: string): Promise<void>
    listRedlines(profileId: string): Promise<AccountRedline[]>
    addRedline(input: AddAccountRedlineInput): Promise<AccountRedline>
    removeRedline(id: string): Promise<void>
    listPlatformAccounts(profileId: string): Promise<AccountPlatformBinding[]>
    addPlatformAccount(input: AddAccountPlatformInput): Promise<AccountPlatformBinding>
    removePlatformAccount(id: string): Promise<void>
    listMemories(profileId: string): Promise<AccountMemory[]>
    addMemory(input: AddAccountMemoryInput): Promise<AddAccountMemoryResult>
    removeMemory(id: string): Promise<void>
    listStyleSamples(profileId: string): Promise<AccountStyleSample[]>
    saveStyleSample(input: SaveAccountStyleSampleInput): Promise<AccountStyleSample>
    removeStyleSample(id: string): Promise<void>
  }
  hotspots: {
    bootstrap(): Promise<HotspotBootstrap>
    saveSourcePreferences(input: SaveHotSourcePreferencesInput): Promise<HotSourcePreference[]>
    refresh(sourceIds?: string[]): Promise<HotSourceResult[]>
    listFavorites(includeArchived?: boolean): Promise<HotFavorite[]>
    addFavorite(input: AddHotFavoriteInput): Promise<AddHotFavoriteResult>
    updateFavoriteTags(input: UpdateHotFavoriteTagsInput): Promise<HotFavorite>
    removeFavorite(id: string): Promise<void>
    /** 收藏归档/恢复（归档不删除，默认列表只显示 active） */
    setFavoriteStatus(id: string, status: 'active' | 'archived'): Promise<HotFavorite>
    /** 用户标签清单（v4 迁移后可自定义） */
    listLabels(): Promise<HotLabel[]>
    saveLabel(input: { id?: string; name: string }): Promise<HotLabel>
    removeLabel(id: string): Promise<void>
    filter(input: FilterHotspotsInput): Promise<FilterHotspotsResult>
    getWeiboStatus(): Promise<WeiboSessionStatus>
    saveWeiboCookie(cookie: string): Promise<WeiboSessionStatus>
    /** 弹出微博官方登录窗口（扫码/手机号），成功后自动保存 Cookie */
    weiboLogin(): Promise<WeiboSessionStatus>
    clearWeiboCookie(): Promise<void>
    /** 订阅热点 AI 筛选的流式事件 */
    onStream(callback: (event: StreamEvent) => void): () => void
  }
  topics: {
    getSchema(): Promise<TopicSchemaField[]>
    saveSchema(fields: TopicSchemaField[]): Promise<TopicSchemaField[]>
    resetSchema(): Promise<TopicSchemaField[]>
    list(libraryOnly?: boolean): Promise<Topic[]>
    generate(input: GenerateTopicsInput): Promise<GenerateTopicsResult>
    /** 按失败项当时的账号/关键词分配重跑单条 */
    retryOne(input: RetryTopicInput): Promise<Topic>
    save(input: SaveTopicInput): Promise<Topic>
    setLocked(id: string, locked: boolean): Promise<Topic>
    setInLibrary(id: string, inLibrary: boolean): Promise<Topic>
    remove(id: string): Promise<void>
    onStream(callback: (event: StreamEvent) => void): () => void
  }
  materials: {
    document(id: string): Promise<{ versionId: string; content: string } | null>
    previewContext(input: { ids: string[]; query: string; providerId?: string; model?: string; baseText?: string }): Promise<MaterialContext>
    list(): Promise<Material[]>
    search(input: MaterialSearchInput): Promise<MaterialSearchResult>
    addSearchResult(input: AddSearchMaterialInput): Promise<{ material: Material; created: boolean }>
    addManual(input: SaveManualMaterialInput): Promise<Material>
    updateManual(id: string, input: SaveManualMaterialInput): Promise<Material>
    /** 上传本地文档作为素材（txt/md/pdf/docx，本地解析） */
    addFile(input: AddFileMaterialInput): Promise<Material>
    /** 粘贴网页链接抓取正文入素材库（含 SSRF 护栏，全文进文档存储供片段溯源） */
    addUrl(input: { url: string; relatedTopicId?: string }): Promise<Material>
    remove(id: string): Promise<void>
    /** 每条素材被哪些文章引用，用于素材选择器与来源回查 */
    usage(): Promise<Record<string, Array<{ id: string; title: string }>>>
  }
  frameworks: {
    listTemplates(): Promise<FrameworkTemplate[]>
    saveTemplate(input: SaveFrameworkTemplateInput): Promise<FrameworkTemplate>
    list(): Promise<Framework[]>
    generate(input: GenerateFrameworksInput): Promise<GenerateFrameworksResult>
    /** 重跑单个失败候选（count=1） */
    retryOne(input: RetryFrameworkInput): Promise<Framework>
    /** 框架版本历史（倒序），供编辑器回滚载入 */
    versions(id: string): Promise<FrameworkVersion[]>
    /** 恢复系统内置默认模板（仅 is_system 模板可调用） */
    resetTemplate(id: string): Promise<FrameworkTemplate>
    save(input: SaveFrameworkInput): Promise<Framework>
    setLocked(id: string, locked: boolean): Promise<Framework>
    remove(id: string): Promise<void>
    onStream(callback: (event: StreamEvent) => void): () => void
  }
  articles: {
    list(): Promise<Article[]>
    listSummaries(query?: ArticleListQuery): Promise<ArticleListResult>
    getSummary(id: string): Promise<ArticleSummary | null>
    factContext(id: string): Promise<{ versionId: string; evidence: MaterialContext | null; confirmed: string[] }>
    confirmFact(input: { articleId: string; versionId: string; key: string; confirmed: boolean }): Promise<void>
    get(id: string): Promise<Article | null>
    getDraft(articleId: string): Promise<WorkDraft | null>
    saveDraft(input: SaveWorkDraftInput): Promise<WorkDraft>
    discardDraft(articleId: string): Promise<void>
    commitDraft(articleId: string, revision: number): Promise<Article>
    generate(input: GenerateArticlesInput): Promise<GenerateArticlesResult>
    revise(input: ReviseArticleInput): Promise<ReviseArticleResult>
    reviseSelection(input: ReviseSelectionInput): Promise<ReviseSelectionResult>
    generateTitles(input: GenerateTitlesDigestInput): Promise<GenerateTitlesDigestResult>
    applyPublishTitle(input: { articleId: string; expectedVersionId: string; title: string }): Promise<Article>
    listRequests(): Promise<CreationRequest[]>
    retryRequest(requestId: string): Promise<GenerateArticlesResult>
    continueResult(requestId: string, index: number): Promise<GenerateArticlesResult>
    recoverResult(requestId: string, index: number, markdown: string): Promise<Article>
    adoptCandidate(input: { articleId: string; candidateId: string; expectedVersionId: string; expectedCandidateVersionId: string }): Promise<Article>
    save(input: SaveArticleInput): Promise<Article>
    restore(input: RestoreArticleVersionInput): Promise<Article>
    /** §7.4：历史版本除了比较与恢复，还要能被命名，否则几十版之后只能靠版本号认 */
    renameVersion(input: RenameArticleVersionInput): Promise<Article>
    setLocked(id: string, locked: boolean): Promise<Article>
    remove(id: string): Promise<void>
    /** 订阅流式生成事件，返回取消订阅函数 */
    onStream(callback: (event: StreamEvent) => void): () => void
  }
  reviews: {
    listRoles(): Promise<ReviewRole[]>
    saveRole(input: SaveReviewRoleInput): Promise<ReviewRole>
    removeRole(id: string): Promise<void>
    /** 导出全部角色为 JSON 文件（备份/跨机迁移）；取消时无 path */
    exportRoles(): Promise<{ path?: string; count: number }>
    /** 导入角色集 JSON：同名并排保留（加「（导入）」后缀），模型绑定仅保留本机存在的供应商 */
    importRoles(): Promise<{ imported: number; renamed: number; canceled?: boolean }>
    listTasks(articleId?: string): Promise<ReviewTask[]>
    /** 不跑 AI，创建一个空评审任务，供“手动添加问题/导入评审”使用 */
    createManualTask(articleId: string): Promise<ReviewTask>
    start(input: StartReviewInput): Promise<StartReviewResult>
    updateProblem(input: UpdateReviewProblemInput): Promise<ReviewProblem>
    /** 批量设置一次评审任务内全部问题的采纳态（全部采纳 / 全部忽略） */
    setProblemsAdopted(taskId: string, adopted: boolean): Promise<void>
    addManualProblem(input: AddManualReviewProblemInput): Promise<ReviewProblem>
    apply(taskId: string, providerId: string, model: string, selectedProblemIds?: string[]): Promise<Article>
    onStream(callback: (event: StreamEvent) => void): () => void
  }
  visuals: {
    studio: import('./visual-studio.js').VisualStudioApi
    createManualPack(articleId: string): Promise<VisualPack>
    list(articleId?: string): Promise<VisualPack[]>
    /** 直接上传图片内容导入为资产 */
    importImageData(input: ImportVisualAssetDataInput): Promise<VisualAsset>
    listAssets(packId: string): Promise<VisualAsset[]>
  }
  layouts: {
    list(articleId?: string): Promise<ArticleLayout[]>
    /** 可用排版主题清单（含适合的文章类型与视觉性格） */
    themes(): Promise<LayoutThemeInfo[]>
    /** 文章类型清单，用于「按类型选主题」 */
    genres(): Promise<LayoutGenreInfo[]>
    /**
     * 实时预览渲染。与正式排版调用同一个 renderLayoutMarkdown，
     * 因此预览所见即最终发布所得。不落库——预览是高频调用。
     */
    renderPreview(input: { articleId?: string; markdown: string; platform?: LayoutPlatform; themeId?: string }): Promise<CreateArticleLayoutResult>
    create(input: CreateArticleLayoutInput): Promise<CreateArticleLayoutResult>
    /** 生成 AI 排版方案（轻编排）：配图插入点 + 推荐模板 + 导读/互动语 */
    generatePlan(input: GenerateLayoutPlanInput): Promise<GenerateLayoutPlanResult>
    getAccountDefault(accountId: string, platform: LayoutPlatform): Promise<AccountLayoutVersion | null>
    listAccountVersions(accountId: string, platform: LayoutPlatform): Promise<AccountLayoutVersion[]>
    setAccountDefault(input: SetAccountLayoutDefaultInput): Promise<AccountLayoutVersion>
    getAccountDraft(accountId: string, platform: LayoutPlatform): Promise<AccountLayoutDraft | null>
    saveAccountDraft(input: SaveAccountLayoutDraftInput): Promise<AccountLayoutDraft>
    listAccountTemplates(accountId: string): Promise<AccountLayoutTemplate[]>
    listCollections(articleId: string): Promise<{ collections: LayoutCollection[]; selectedId: string | null }>
    saveCollection(input: { articleId: string; collectionId?: string; name: string; templateId: string | null }): Promise<LayoutCollection>
    assignCollection(articleId: string, collectionId: string | null): Promise<void>
    saveAccountTemplate(input: SaveAccountLayoutTemplateInput): Promise<AccountLayoutTemplate>
    removeAccountTemplate(accountId: string, id: string, expectedRevision: number): Promise<void>
    activateAccountDraft(accountId: string, platform: LayoutPlatform, revision: number): Promise<AccountLayoutVersion>
    previewSample(input: LayoutPreviewSampleInput): Promise<LayoutPreviewResult>
    previewArticle(input: CreateArticleLayoutInput): Promise<LayoutPreviewResult>
    /** 渲染级检测（阶段四）：隐藏窗口真实测量溢出/叠字。推送前主进程也会自动执行 */
    renderCheck(layoutId: string): Promise<import('./render-measure.js').LayoutRenderIssue[]>
    checkWechatOutput(layoutId: string): Promise<LayoutViolation[]>
    remove(id: string): Promise<void>
  }
  publishing: {
    getWechatChannel(): Promise<WechatPublishChannel>
    saveWechatChannel(input: SaveWechatPublishChannelInput): Promise<WechatPublishChannel>
    testWechatChannel(input?: SaveWechatPublishChannelInput): Promise<{ ok: boolean; latencyMs: number; message: string }>
    getForm(articleId: string): Promise<PublishFormDraft | null>
    saveForm(input: PublishFormDraft): Promise<void>
    preflight(input: PushWechatDraftInput): Promise<DeliveryCheck>
    retry(publicationId: string): Promise<Publication>
    resolveUnknown(input: { id: string; decision: 'received' | 'not-received' | 'unresolved' | 'not-published'; note: string; expectedUpdatedAt: string; remoteId?: string }): Promise<Publication>
    list(): Promise<Publication[]>
    pushWechatDraft(input: PushWechatDraftInput): Promise<Publication>
    /** 发表（freepublish）：把已推送草稿箱的记录提交发布，成功回填 msgid/URL；发表不可撤回，UI 需先确认 */
    publish(input: { publicationId: string; expected: PushWechatDraftInput }): Promise<Publication>
    /** 续查进行中的发表任务（unknown 记录的「核对发表结果」） */
    checkPublish(input: { publicationId: string }): Promise<Publication>
    /** 上传公众号正文图片并返回可用于粘贴的 HTML；不创建草稿 */
    update(input: UpdatePublicationInput): Promise<Publication>
    /** 记录发布复盘（目标/结果/经验），传空即清除 */
    saveRetro(input: SavePublicationRetroInput): Promise<Publication>
    /** H1 数据回填脚手架：从公众号 datacube 拉取发表态文章的阅读/分享数据并写入复盘 metrics */
    refreshMetrics(input: { publicationId: string }): Promise<Publication>
    /** 把图片资产上传到公众号素材库，回填 media_id */
    uploadWechatCover(input: { assetId: string }): Promise<VisualAsset>
  }
}

/**
 * 账号默认字段：与 PRD（八字段）及内置 account.generate 提示词的输出契约保持一致。
 * 此前多出的「选题方向」不在提示词输出契约内，AI 永远不会填充，只能留空。
 */
export const DEFAULT_ACCOUNT_FIELD_NAMES = [
  '账号名称',
  '简介',
  '领域',
  '目标受众',
  '写作风格',
  'IP人设',
  '差异化定位',
  '价值主张'
] as const

export const WIZARD_QUESTIONS = [
  { id: 'name', question: '这个账号叫什么？', hint: '例如：量子观察者' },
  { id: 'domain', question: '主要做哪个领域？', hint: '例如：科技科普、职场成长、生活方式' },
  { id: 'audience', question: '写给谁看？', hint: '例如：对科技感兴趣、希望快速看懂新趋势的上班族' },
  { id: 'style', question: '希望是什么写作风格或语气？', hint: '例如：轻松幽默、理性克制、故事化表达' },
  { id: 'persona', question: '这个账号扮演什么 IP 角色？', hint: '例如：陪你一起好奇的朋友、经验丰富的教练' },
  { id: 'difference', question: '和同类账号相比，有什么不同？', hint: '例如：用生活类比讲清原理，并给出可核查的来源' },
  { id: 'value', question: '关注后能给读者带来什么？', hint: '例如：每周看懂一个科技概念，学会判断相关信息' }
] as const

export const DEFAULT_TOPIC_SCHEMA_FIELD_NAMES = [
  '选题主题',
  '切入角度',
  '目标读者',
  '核心观点',
  '情绪基调',
  '拟标题方向',
  '备注'
] as const

export interface WritingSkill { id: string; name: string; content: string }
