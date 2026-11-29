# Design Document

## Overview

本设计在不引入新框架的前提下，改造四个既有骨架，并新增三个小组件，使主进程具备「无界面、可并发、受控、可驻留」的任务执行能力，同时修掉若干会误判成败的缺陷。

改造的既有骨架：

- Model_Gateway：在其唯一的出站重试入口处插入限流、熔断、用量判断，并让 429 退避读取 Retry-After。
- Generation_Registry：在保留 domain 级旧签名的同时，增加按 Lock_Key 的互斥与按类别的并发槽位。
- runGeneration（现居 ipc.ts）：抽成不依赖 IpcMainInvokeEvent 的 Task_Runner，事件改为向全部窗口广播。
- Migration_Runner：让每个迁移步骤在事务内原子提交，迁移前自动备份，支持「关外键重建表」。

新增的小组件：

- Settings_Store：基于新表 app_settings 的键值设置，承载并发、用量上限、熔断阈值、文本参考单价与各环节默认模型。
- Composition_Root：集中创建全部服务与 Task_Runner，供 IPC 层、App_Shell 和将来的编排器共用。
- App_Shell 托盘与关窗驻留：关窗不退出、托盘可显隐与退出。

本设计只新增一个数据库迁移步骤 v7（创建 app_settings）。批次 E、F 的版本号顺延为 v8、v9，需同步更新 Handoff_Doc。

设计原则：所有新增拦截都挂在既有「唯一入口」上（出站请求、记账、取锁、迁移），避免散落到各服务；渲染层事件协议与各 IPC 的可见行为保持不变。

## Architecture

主进程运行时的依赖关系：

    App_Shell (index.ts)
      └─ createAppContainer()  [composition-root.ts]
           ├─ App_Database ── Settings_Store ── Migration_Runner
           ├─ Model_Gateway ── Provider_Limiter / Circuit_Breaker / Usage_Guard
           ├─ Model_Route_Store (读 Settings_Store + App_Database)
           ├─ 各创作服务 (topic/framework/article/review/visual/layout/title/publish...)
           └─ Task_Runner ── Generation_Registry / Task_Ledger / Generation_Outcome / Broadcaster
      ├─ registerIpc(container)         // IPC 层只接收实例，不再自行 new 服务
      ├─ Tray + window close/quit 逻辑  // 查询 container.hasActiveWork()
      └─ restore 流程                   // 经 Operation_Gate 与 Task_Runner 协调

一次生成任务（无论来自 IPC 还是将来的编排器）都走同一条路径：

    调用方 → Task_Runner.run({domain, lockKey, category, label}, task)
      → Generation_Registry 取 Lock_Key + 并发槽位（满则排队）
      → Task_Ledger 登记 running，Broadcaster 广播 started
      → task(signal) 执行，内部调 Model_Gateway
          → Usage_Guard.precheck → Circuit_Breaker.guard → Provider_Limiter.run
          → requestJsonWithRetry（Retry-After 感知）→ recordModelCall
          → Circuit_Breaker/Usage_Guard 依据结果更新
      → Generation_Outcome 归类 → Task_Ledger 落终态 → Broadcaster 广播 done/failed
      → 释放 Lock_Key 与槽位

一次模型调用的拦截顺序固定为：用量预检 → 熔断闸门 → 供应商限流 → 重试循环。取消信号自 Task_Runner 的 AbortSignal 一路透传到 fetch。

## Components and Interfaces

### Composition_Root（新增 src/main/composition-root.ts）· Req 6

把 index.ts 的 whenReady 里散落的 new 全部迁入一个函数，返回一个容器对象。index.ts 只负责生命周期与窗口；registerIpc 接收容器；App_Shell 和将来的编排器也从容器取服务。

    interface AppContainer {
      database: AppDatabase
      settings: SettingsStore
      gateway: ModelGateway
      modelRoutes: ModelRouteStore
      taskRunner: TaskRunner
      // 既有服务实例，含过去在 IPC 内部 new 的 Title/Url/Import/VisualStudio
      services: { topicGenerator; frameworkGenerator; articleGenerator; reviewService;
                  visualPackGenerator; visualAssetService; layoutPlanService; articleLayoutService;
                  titleDigestService; urlMaterialService; contentImportService; wechatPublishService;
                  visualStudioService; visualStudioQueue; workspace; ... }
      hasActiveWork(): boolean
      dispose(): void
    }
    function createAppContainer(dataPath: string): AppContainer

要点：

- 现在在 registerIpc / registerVisualStudioIpc 内部创建的 TitleDigestService、UrlMaterialService、ContentImportService、VisualStudioService、VisualStudioQueue 一律上移到容器，IPC 注册函数改为从参数取实例（满足 Req 6.1）。
- hasActiveWork() 聚合：Task_Runner 的在运行/排队任务、Generation_Registry 的子任务、VisualStudioQueue 的 running 作业、WechatPublishService 的 pushing/uploading 标志（供 Req 13、14 判断 Active_Work）。
- dispose() 保持现有 before-quit 的清理顺序。

### Task_Runner（新增 src/main/services/task-runner.ts）· Req 6、7

把 ipc.ts 的 runGeneration 整体抽出，去掉对 IpcMainInvokeEvent 的依赖；事件改为经注入的 Broadcaster 发往全部窗口。

    type GenerationCategory = 'text' | 'image'
    interface RunSpec { domain: GenerationDomain; lockKey?: string; category?: GenerationCategory; label?: string; taskId?: string }
    interface TaskRunner {
      run<T>(spec: RunSpec, task: (signal: AbortSignal) => Promise<T>): Promise<T>
      cancel(by: { taskId?: string; domain?: GenerationDomain }): boolean
      activeDomains(): GenerationDomain[]
      hasActive(): boolean
    }
    // Broadcaster：向 BrowserWindow.getAllWindows() 的每个未销毁 webContents 发送
    type Broadcaster = (channel: string, payload: unknown) => void

要点：

- run() 内部复刻现有 runGeneration 的全部语义：登记 Task_Ledger、ProviderConfigError 时删除任务行、按 Generation_Outcome 归类、写 generation_results、cancelled/failed 落终态（Req 6.3）。
- GenerationEvent 字段结构不变；仅把发送从「event.sender 单发」改为「广播」（Req 6.4）。App.tsx 现有订阅按 domain 维护运行集合，广播后多窗口都能收到，单窗口场景行为不变。
- lockKey 缺省回退为 domain 自身字符串，等价于现有 domain 级互斥；显式传入 article:<id> 时即按文章互斥（Req 7）。
- 取 Lock_Key 与登记台账若在任务开始前抛错，run() 在 finally 中释放锁与槽位（Req 7.8）。
- ipc.ts 的 runGeneration 改为 container.taskRunner.run(...) 的薄包装，保留 14 个调用点不动（Req 6.5）。

### Generation_Registry 改造 · Req 7

现有 active: Map<domain> 与 children 保留。新增：

    interface AcquireSpec { domain: GenerationDomain; lockKey: string; category: 'text' | 'image'; label?: string }
    interface Lease { readonly taskId: string; readonly signal: AbortSignal; release(): void }
    function acquire(spec: AcquireSpec): Promise<Lease>   // 锁被占抛 GenerationConflictError；槽位满则 await 空位
    // 兼容保留：beginGeneration(domain,label?) / endGeneration(domain) / beginGenerationChild / cancelGeneration / cancelAllGenerations

要点：

- Lock_Key 互斥用 Map<lockKey, Lease>；同 Lock_Key 再次 acquire 直接抛 GenerationConflictError（Req 7.2、7.4）。
- 并发槽位用按类别的计数信号量，上限读 Settings_Store（text 默认 3、image 默认 2）；满时排队而非失败（Req 7.5、7.6）。
- release() 只删除自己持有的 lockKey 与归还自己占的槽位（Req 7.7）。
- beginGeneration(domain) 实现为 acquire({lockKey: domain, category: 'text'}) 的同步快捷路径，保持「同 domain 冲突即抛」的旧语义（Req 7.1）。
- cancelGeneration(domain) 继续按 domain abort；cancel 后 Lease 的 release 由任务 finally 负责，避免只 abort 不释放（配合 Task_Runner）。

### Model_Gateway 拦截链 · Req 9、10、11

在 Model_Gateway 增加一个私有包装 executeOutbound，chat / image / editImage / 轮询 / testDraft 等所有出站路径都经它进入。拦截顺序：用量预检 → 熔断闸门 → 供应商限流 → 既有重试循环。

    interface OutboundCtx { providerId: string; category: 'text' | 'image'; taskId?: string; estimatedTokens?: number }
    private executeOutbound<T>(ctx, run: () => Promise<T>): Promise<T>

Provider_Limiter（Req 9.1、9.2）：

    class ProviderLimiter { run<T>(providerId, fn): Promise<T> }   // 每供应商计数信号量，满则排队

- 每供应商、每类别的在途上限读 Settings_Store，缺省 text 6 / image 3，高于任务级槽位，避免批量任务占满后界面上的选区改写、标题摘要被堵住。chat、chatStream、generateImage、editImage、resumeImageTask 经限流；testDraft 与 uploadImage 不限流。实现上把原方法改名为私有的 *Direct，由同名公开方法包一层 limiter.run，熔断与用量预检后续挂在同一包装点。
- 仅限制并发，不改变单请求的既有超时与回退（Req 9.8）。

Retry-After 感知（Req 9.3、9.4、9.5、9.6、9.7）：

- 在 GatewayError 增加可选字段 retryAfterMs。fromHttpError 读取响应头 Retry-After（秒或 HTTP-date）解析为毫秒写入该字段；需要把 Response 的 headers 传入 fromHttpError（当前只传了 status/message/endpoint）。
- requestJsonWithRetry 的重试策略（retryDelayMs）：429 与 5xx 最多重试 5 次，超时与连接类网络错误保持最多 2 次（地址填错时不长时间空等）。等待时长：若错误带 retryAfterMs 用之，超过 60s 则不再重试；否则指数退避（429 起步 2s、5xx 起步 1s、其余 0.5s）叠加等比抖动，单次上限 60s（Req 9.3、9.4、9.5）。429 报文命中额度/余额耗尽特征时标记 retryable=false，不重试。流式请求遇 429 时先按同一策略等待再重连。
- 等待用可取消的 sleep：await Promise.race([timer, abortPromise(signal)])，取消时清定时器并抛 CancelledError（Req 9.7）。
- 重试用尽仍 429 时抛 RateLimitError，消息标注「限流失败，可稍后重试」（Req 9.6）。requestSyncImageWithRetry 同步采用 Retry-After 与可取消等待。

Circuit_Breaker（Req 11）：

    class CircuitBreaker {
      guard(providerId): void          // 熔断中抛 CircuitOpenError('供应商暂时熔断，请稍后重试')
      onResult(providerId, ok, kind?): void   // 成功清零；失败累加；CancelledError 不计
    }

- 阈值与时长读 Settings_Store，缺省连续失败 5 次、熔断 5 分钟（Req 11.2、11.6）。
- guard 在限流之前执行；onResult 在 recordModelCall 附近按成败调用（Req 11.1、11.4、11.5）。熔断状态按进程内 Map 维护，重启自然清零。

Usage_Guard（Req 10）：

    class UsageGuard {
      precheck(ctx: OutboundCtx): void  // 关闭或未超限则放行；后台超限抛 UsageLimitError；UI 超限交由上层确认
    }

- 配置（启用开关、每日上限、单任务上限、文本参考单价）读 Settings_Store；默认关闭即全放行（Req 10.1、10.2）。
- 估算基于 model_calls 台账：按 provider_id+model 聚合当日（应用本地时区自然日，Req 10.7）与当前 task_id 的 tokens，乘以参考单价得金额；单价缺失的模型改用 token 上限（Req 10.3、10.4）。model_calls 现有的 task_id 列存的是生图供应商的远程任务 ID，不能用于按生成任务统计；需要新增一列（例如 generation_task_id），记账时写入 currentTaskContext()?.taskId（task-runner.ts）。若通过 MIGRATIONS 新增迁移，批次 E、F 的版本号需再顺延。
- Background_Task 超限：precheck 抛 UsageLimitError，Task_Runner 归类为 failed、detail「因超出用量上限暂停」（Req 10.5）。
- UI_Task 超限：executeOutbound 不直接拦截，改由 IPC 层在发起前查 UsageGuard.willExceed 并向渲染层返回「需确认」，用户确认后带 confirmed 标志再次调用（Req 10.6）。区分来源靠 OutboundCtx 是否由 Task_Runner 的 Background 上下文发起。

### Migration_Runner 改造 · Req 4

MigrationStep 增加一个可选声明；applyPendingMigrations 改为逐步事务化执行。

    interface MigrationStep { version: number; description: string; foreignKeysOff?: boolean; up(db): void }

执行每个待执行步骤（版本号 > 当前库版本）：

- 普通步骤：BEGIN IMMEDIATE → step.up(db) → recordVersion(version) → COMMIT；异常则 ROLLBACK 并把版本号停在上一完成版本后抛出（Req 4.1、4.2）。
- 声明 foreignKeysOff 的步骤：先 PRAGMA foreign_keys=OFF（必须在 BEGIN 之前，事务内该 PRAGMA 无效）→ BEGIN IMMEDIATE → step.up → PRAGMA foreign_key_check（有违例则 ROLLBACK 并抛含表名的错误）→ recordVersion → COMMIT；finally 恢复 PRAGMA foreign_keys=ON（Req 4.7、4.8）。此法沿用 database.ts 既有 upgradeVisualPacks 的模式。
- 关外键重建父表时，子表行因外键关闭不被级联删除；以「重建 publish_channels 后 publish_channel_secrets、publications 行数与内容不变」的测试守住（Req 4.9）。

迁移前备份（在执行第一个待执行步骤之前，于 AppDatabase.migrate 内）：

- 若库已有业务表且非内存库：备份为 <db 文件名>.pre-v<本次将达到的最高版本> ；失败则不执行任何步骤并抛错（Req 4.3、4.5、4.6）。
- 备份后清理：保留版本号最大的 3 份 .pre-v* ，删除其余；不触碰 .pre-optimization 与 .pre-restore（Req 4.4）。
- 现有 v4/v5/v6 步骤定义与执行结果不变（Req 4.10）。

### Settings_Store（新增 src/main/repositories/settings-repository.ts）· Req 5

迁移 v7 建表：

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL
    );

    interface SettingsStore {
      get<T>(key: string, schema: ZodType<T>, fallback: T): T
      set<T>(key: string, value: T): void
      remove(key: string): void
    }

- get 读行、JSON.parse、用传入的 zod schema 校验；解析失败或不合法返回 fallback 并在 Main_Log 记一次 warn（Req 5.2、5.3）。
- app_settings 是普通表，随 VACUUM INTO 备份、随恢复生效，无需额外处理（Req 5.4）。
- 设置键目录见 Data Models。
- 文档收尾：把 Handoff_Doc 中批次 E=v8、批次 F=v9 一并改掉（Req 5.5）。

### Model_Route_Store（新增 src/main/services/model-route-store.ts）· Req 12

    interface ModelTarget { providerId: string; model: string }
    interface ModelRouteStore {
      save(stage: string, target: ModelTarget): void       // 写 Settings_Store 键 model-route:<stage>
      resolve(stage: string, capability: 'text' | 'image'): ModelTarget | null
    }

- 新增 IPC：model-route:save（渲染层各环节 setModelTarget 变化时调用，Req 12.2）；主进程 resolve 供将来编排器使用。
- resolve 只返回当前 enabled、具备所需能力、凭据可用的模型；已存默认不可用时回退到该能力类别任一可用模型，皆无则返回 null（Req 12.3、12.4）。
- 渲染层 useModelTarget 的 localStorage 记忆保持原样，仅额外发一次 save；用户看到的默认选择不变（Req 12.5）。
- 生成类 IPC 仍接收显式 providerId/model，契约不变（Req 12.6）。

### 成稿完成判定与标题规范化 · Req 1

content-completion.ts 的 contentCompletion 维持 truncated（length/max_tokens）与 blocked（content_filter/refusal）分支不变；把「其余（含 finish_reason 缺失或未知值）且内容非空」仍返回 unverified（Req 1.1、1.2、1.3）。

article-generator.ts 的 executePrepared 改动：completion === 'unverified' 时不再抛错，而是按成功落库，并把「未确认结束标记，请核对内容是否完整」并入结果消息；length/max_tokens/content_filter/refusal 仍抛错保持失败语义。

Markdown_Normalizer 重写（纯函数，便于单测）：

    function normalizeMarkdown(content, fallbackTitle?: string): { markdown: string; notes: string[] }

- 一级标题行判定：去掉行首至多 3 个空格后，匹配 ^#(空格或制表符)+非空（Req 1.4）。
- 整体代码围栏：若 trim 后被单个 markdown 围栏包裹且围栏内以一级标题行开头，取围栏内内容、不加 note（Req 1.8，保持现状）。
- 否则定位首个一级标题行：其前有非空白文字则删除其前全部内容，note 加「已移除标题前的前言」（Req 1.5）；删除后若最后一个非空行仅为三反引号则删掉该行（Req 1.6）。
- 无任何一级标题行：行首插入一行一级标题，标题取 fallbackTitle（调用方按「改稿原标题→框架 manualTopic→选题种子词→未命名文章」依次解析后传入），note 加「已自动补充标题」（Req 1.7）。
- 调用方把 notes 用分号连接后并入结果消息（Req 1.9）。

### 排版空方案如实记为失败 · Req 2

generation-outcome.ts 增加识别：当结果对象含 plan 字段且 extractionMatched === false 时，返回 { status: 'failed', detail: '模型未输出约定的排版方案' }（Req 2.1）。Task_Runner 据此落 failed 并广播 status=failed（Req 2.2）。LayoutPlanService.generate 仍原样返回结果与警告，排版页展示与手动编辑不变（Req 2.3）。extractionMatched === true 时归类不变（Req 2.4）。

### UnsavedDraftError · Req 3

新增错误类（放 src/shared/contracts.ts 或 workflow 同域），携带 articleId，message 与现有 assertSaved 文案逐字相同（Req 3.1、3.2）。assertSaved 改为抛该类。ipc-errors.ts 的 toFriendlyIpcError 对其保持与普通 Error 相同的消息传递，渲染层提示不变（Req 3.3）。Review/VisualPack/LayoutPlan/ArticleLayout/WechatPublish/Workspace 的调用点时机与结果不变（Req 3.4）。

### 「挑选与应用」服务方法 · Req 8

把现居 IPC/渲染层的应用逻辑下沉为可被主进程直接调用的服务方法，IPC 改为薄委托：

- TitleDigestService.applyTitleAndDigest({ articleId, title, digest, expectedVersionId }): 改写一级标题 → saveArticle（延续 currentVersionId 语义）→ 写 publish_form_drafts 摘要（Req 8.1）。
- adoptCandidate({ articleId, candidateId, expectedVersionId, expectedCandidateVersionId }): 承接现 ipc.ts articles:adopt-candidate 的事务（校验归属与版本、合并、复制证据、adoptReviewCandidate），落 Article_Generator 或 Review_Service（Req 8.2）。
- ArticleLayoutService.create 内置主题存在性校验（现在在 layouts:create handler 内），IPC 委托后结果不变（Req 8.3）。
- VisualAssetService.generatePackImages({ packId, inlineModel, coverModel, ... }): 按方案批量补齐未出图的插图与封面并选定封面资产，复用现有逐图 generate（Req 8.4）。
- WechatPublishService.pushDraft 内部对 platform==='wechat' 的排版稿执行渲染级检测（把 ipc-publishing.ts 推送前的 checkLayoutRendering 下沉），有问题则抛错终止（Req 8.5）。
- 各相关 IPC 改为委托上述方法，入参校验、返回值、错误与版本冲突语义不变（Req 8.6、8.7）。

### App_Shell 托盘与关窗驻留 · Req 13

index.ts 改动：

- 主窗口 close 事件：若 hasActiveWork() 为真，event.preventDefault() 并 hide()，保持进程与任务（Req 13.1）；否则沿用现状退出（Req 13.4，macOS 分支不变）。
- 托盘：首次进入后台时创建 Tray（图标用应用图标的 nativeImage；若缺少小尺寸图标，在 build 资源下新增一枚 32x32 PNG），菜单含「显示窗口」「退出」（Req 13.2）。点击托盘或「显示窗口」→ show()+focus()（Req 13.3）。
- 「退出」：若 hasActiveWork() 为真，弹原生确认框，确认后 cancelAllGenerations() 再 app.quit()；否则直接退出（Req 13.5、13.6）。
- 引入 app.isQuitting 标志区分「关窗驻留」与「真正退出」，before-quit 清理顺序不变（Req 13.7）。
- window-all-closed：驻留期间不触发退出（因为窗口是 hide 非 close 销毁，或在 close 时已 preventDefault）。

### 备份恢复与后台任务互斥 · Req 14

- Task_Runner.run 的任务体包进 Operation_Gate.run(op, false, channel)，使 Operation_Gate 的 activeChannels 能看到 Background_Task 与 UI_Task（Req 14.1）。现有 IPC 已各自经 OperationGate，不重复包裹。
- 恢复仍是 exclusive 操作：进行中阻止新任务开始（Req 14.2）。
- app:backup-restore 的 IPC 流程：若 hasActiveWork() 为真，先返回「需确认」给渲染层；确认后 cancel 全部 Active_Work、await 其结束，再调 workspace.restoreBackup（Req 14.3）。restoreFrom 的 .pre-restore 自动回退不变（Req 14.4）。
- 备份继续用 VACUUM INTO 的一致性快照，可与任务并存（Req 14.5）。

### 补齐取消信号 · Req 15

- LayoutPlanService.generate 首轮 this.gateway.chat(request) 补传 { signal }（Req 15.1）。
- FrameworkGenerator 预研 materialSearchService.search 增加 signal 形参并透传（Req 15.2）。
- ModelGateway.chat 已读 options.signal；executeOutbound 与可取消等待确保 UnifiedRequest.signal 全程生效，兑现 types.ts 注释契约（Req 15.3）。
- articles:revise-selection、articles:generate-titles 改为经 Task_Runner.run 运行，各自 Lock_Key 形如 selection:<articleId>、titles:<articleId>，与成稿改稿（article:<id>）不同键，故不互斥也不构成依赖死锁，但占用 text 槽位（Req 15.4）。
- 上述调用收到取消即停止后续模型请求并由 Task_Runner 释放锁与槽位（Req 15.5）。

### 重启回收残留任务 · Req 16

在 AppDatabase.migrate 收尾处，紧邻现有 markInterruptedGenerationTasks，新增 markInterruptedReviewTasks：把 review_tasks 中 status='running' 的行置为 failed，failures_json 写入说明「应用重启中断，可重新发起评审」（Req 16.1）。generation_tasks 的 interrupted、creation_results、image_tasks、VisualStudioQueue 的既有恢复均不变（Req 16.2、16.3）。回收后台账与评审列表不再有残留 running（Req 16.4）。

### 无人值守兜底 · Req 17

- App_Shell 在 app.whenReady 之前注册 process.on('unhandledRejection') 与 process.on('uncaughtException')：写 Main_Log（<userData>/logs/main.log，追加写），不退出（Req 17.1、17.2）。stdout-guard.ts 已有写盘先例可复用。
- 任务内未捕获错误本就被 Task_Runner 的 try/catch 归类为 failed 并释放锁（Req 17.3）；进程级处理器只兜底「漏网」的异常。
- Render_Checker（layout-render-check.ts）改为串行队列：维护一个 Promise 链，一次只处理一个检测请求（Req 17.4）。单次检测用 30s 超时包裹 executeJavaScript，超时即结束该次并释放占用（Req 17.5）。每次检测前若 measureWindow 已销毁或上次加载失败则重建（Req 17.6）。「检测到问题即阻止推送」的判定不变（Req 17.7）。

### 评审与配图注入账号上下文 · Req 18

- Review_Service.run 取 article.accountId 对应账号，用 serializeAccountXml(fields, redlines, { memoryLimit })，不传 samples，拼入该角色的 system 或 user 消息；注入后仍过 contextBudget（Req 18.1、18.2）。
- VisualPackGenerator.generate 同样按 article.accountId 注入定位与红线（Req 18.3）。
- 两者都按 article.accountId（文章自身账号），非界面当前账号；无账号时行为不变（Req 18.4、18.5）。

## Data Models

新增表（迁移 v7）：

    app_settings(key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)

Settings_Store 键目录（均带 zod schema 与默认值）：

- concurrency: { text: 3, image: 2 }
- provider-concurrency: { text: 6, image: 3 }
- usage-limit: { enabled: false, dailyCapCny: number|null, perTaskCapCny: number|null, perTaskTokenCap: number|null, textPricing: Record<model, { inPerM: number; outPerM: number }> }
- circuit-breaker: { failureThreshold: 5, cooldownMs: 300000 }
- model-route:<stage>: { providerId: string; model: string }

说明：文本参考单价从渲染层 localStorage（moliu:ledger-text-pricing:v1）迁移到 usage-limit.textPricing，使主进程可据以估算金额；数据页继续读写同一值，改为经 IPC 落 Settings_Store。

既有结构复用（不新增列）：

- model_calls 的 cost_usd 与时间戳支撑 Usage_Guard 的当日统计；单任务统计需要新增生成任务 ID 列（现有 task_id 存的是生图供应商的远程任务 ID）。
- generation_tasks、review_tasks 的 status 机不变，仅新增重启回收写入。
- GenerationEvent 契约字段不变（Req 6.4），仅发送范围由单发改广播。

## Error Handling

新增/强化的错误类型及归属：

- UnsavedDraftError（可区分，消息与现状一致）：Task_Runner 归为 failed；将来编排器据类型识别为「等待用户」。
- RateLimitError（重试用尽后）：终态失败，消息标注可稍后重试；供手动/编排重试。
- CircuitOpenError：熔断期内直接拒绝，提示稍后重试；不计入新的失败累加。
- UsageLimitError：Background_Task 归 failed、detail「因超出用量上限暂停」；UI_Task 走「需确认」而非抛错。
- CancelledError：沿用现状，归 cancelled 并保留已完成结果；不计入熔断失败。

统一经 ipc-errors.ts 的 toFriendlyIpcError 透传消息，渲染层既有提示文案不变。拦截链顺序（用量→熔断→限流→重试）保证：熔断时不占用限流槽位；取消在等待阶段即时生效。

## Correctness Properties

以下不变量对任意输入都应成立，可作为基于属性的测试基准。

### Property 1: 锁互斥

任意时刻，持有相同 Lock_Key 的运行中任务至多一个。

**Validates: Requirements 7.2, 7.3**

### Property 2: 槽位上界

任意时刻，某类别运行中任务数不超过该类别的槽位上限；超出的任务排队等待而非失败。

**Validates: Requirements 7.5, 7.6**

### Property 3: 必然释放

任务以任何方式结束（成功、失败、取消、抛错）后，其 Lock_Key 与槽位都被释放，进程内不残留。

**Validates: Requirements 7.7, 7.8**

### Property 4: 台账终态

每个进入台账的任务最终落到唯一终态，不会在进程空闲时停留在 running。

**Validates: Requirements 6.3, 16.4**

### Property 5: 标题规范化幂等

normalizeMarkdown 的输出必含一级标题，且首个一级标题行之前无非空白文字；对已满足该条件的输入再次执行内容不变且不产生 note。

**Validates: Requirements 1.4, 1.5, 1.7**

### Property 6: 完成判定单调

内容非空且无截断（length/max_tokens）与拒绝（content_filter/refusal）标记时，绝不因缺少结束标记而判失败。

**Validates: Requirements 1.1**

### Property 7: 迁移原子性

对任意库，迁移结束后的版本号等于最后一个成功提交的步骤版本；失败步骤的 schema 改动不可见。

**Validates: Requirements 4.1, 4.2**

### Property 8: 外键重建保全

关外键重建父表后，引用它的子表行数与内容不变，且 foreign_key_check 无违例。

**Validates: Requirements 4.9**

### Property 9: 退避有界

每次重试等待不超过 60 秒，重试次数不超过 5；响应带 Retry-After 时等待不短于其指定值（受上限约束）。

**Validates: Requirements 9.4, 9.5**

### Property 10: 熔断单调

某供应商连续失败达阈值后，在冷却期内其调用一律被拒；任意一次成功将连续失败计数清零。

**Validates: Requirements 11.1, 11.2**

### Property 11: 用量放行

用量上限关闭时，所有模型调用放行，行为与现状等价。

**Validates: Requirements 10.2**

### Property 12: 账号隔离

注入的账号上下文恒取自文章自身的 accountId，与界面当前账号无关；无 accountId 时不注入。

**Validates: Requirements 18.4, 18.5**

### Property 13: 取消即时

取消信号触发后，对应路径不再发起新的模型请求。

**Validates: Requirements 9.7, 15.5**

### Property 14: 设置健壮

任意 app_settings 值损坏或不合法时，读取返回该键默认值且不抛出。

**Validates: Requirements 5.3**
## Testing Strategy

沿用 vitest；新增与修改的测试（与验收命令一并跑绿）：

- normalizeMarkdown 纯函数：前言剥离、补标题（四级回退取值）、尾部围栏清理、整体围栏保持、多 note 合并；建议对「任意前言+任意一级标题」做基于属性的用例。
- contentCompletion / executePrepared：unverified 落库成功且带提示；length/filter 仍失败。
- generation-outcome：plan 且 extractionMatched=false → failed；true → 不变。
- Migration_Runner：步骤异常回滚且版本停留；foreignKeysOff 步骤重建 publish_channels 后 publish_channel_secrets 与 publications 零丢失；foreign_key_check 违例回滚；.pre-v 备份生成与「保留 3 份」清理；内存库不备份。
- Settings_Store：坏 JSON/不合法返回默认并告警；读写往返。
- Generation_Registry：同 Lock_Key 冲突、不同 article 并行、槽位满排队、释放只影响自身、beginGeneration 旧语义不变。
- Task_Runner：台账登记与终态、ProviderConfigError 删行、广播到多窗口（以 fake 多 webContents 验证）、取消释放锁。
- Model_Gateway：用 fake timers 验证 Retry-After 优先、指数退避+抖动、单次 ≤60s、最多 5 次、等待期可取消；Circuit_Breaker 连续 5 次→熔断 5 分钟→到期恢复、Cancelled 不计；ProviderLimiter 并发上限排队；Usage_Guard 当日/单任务超限（后台抛错、UI 需确认）、单价缺失走 token 上限、时区按本地自然日。
- 回收：review_tasks running → failed 带说明。
- Render_Checker：串行化、30s 超时、窗口销毁后重建；阻止推送判定不变。
- 账号注入：Review/VisualPack 按 article.accountId 注入定位红线、不含样文、无账号时不变。
- 回归：现有全部单测保持通过；node scripts/smoke-workflow.mjs 通过。

验收命令（PowerShell 5.1）：

    npm.cmd run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm.cmd test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm.cmd run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node scripts/smoke-workflow.mjs

## Rollout and Compatibility

- 仅新增迁移 v7（app_settings）；批次 E、F 顺延 v8、v9，同步改 Handoff_Doc。无旧项目数据迁移工具（延续现状）。
- 向后兼容：beginGeneration(domain,label?) 等旧签名保留；GenerationEvent 协议不变；渲染层各环节模型记忆、提示文案、页面行为不变；用量上限默认关闭即全程等价现状。
- 默认值（并发 text3/image2、限流重试 5 次/单次≤60s、熔断 5 次/5 分钟、用量默认关闭、账号注入不含样文）均来自 requirements.md 的待确认决策；若用户调整，仅改 Settings_Store 默认与少量常量。
- 落地顺序建议：Settings_Store 与 Migration_Runner（基座）→ Task_Runner 与 Generation_Registry → Model_Gateway 拦截链 → 服务下沉与账号注入 → App_Shell 托盘与恢复流程 → 假成败修复与回收兜底。每步后跑验收命令，保持零回归。
