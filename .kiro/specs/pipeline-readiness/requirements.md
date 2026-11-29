# Requirements Document

## Introduction

本规格名为「一键生成前置改造」（pipeline-readiness）。它清除代码层面阻碍「审批后一键出文」和无人值守运行的问题，为 docs/HANDOFF-2026-11-28-批次E与批次F.md 中的批次 E（确定性一键生成流水线）和批次 F（多公众号通道）打基础。本规格不实现流水线本身。

完成后应达到：

- 主进程代码可以不经过渲染进程，直接调用每个创作环节的服务，并与界面操作共用锁、任务台账和取消机制；
- 不同文章的任务可以并行，批量运行时不会因为限流、单个供应商故障或用量失控而成片失败；
- 关闭窗口、备份恢复、应用重启和未处理异常不会中断或卡死后台任务；
- 手动成稿不再出现「内容可用却判失败」，排版不再出现「方案为空却记成功」；
- 评审与配图方案按文章所属账号注入定位与红线；
- 迁移执行器能安全支撑批次 F 重建 publish_channels 表。

范围外：

- 流水线本身：pipeline_runs、pipeline_run_steps、account_workflow_recipes 三张表，编排器，审批闸门，生产队列界面（批次 E）；
- 多公众号通道、跨号选题防撞车、按账号配置提示词与评审角色（批次 F）；
- 网页抓取的 SSRF 修复、模型上下文上限的配置引导、启动失败时的阻塞对话框。

约束：

- 不引入 LangChain、LangGraph、Deep Agents 等 Agent 框架，继续基于现有 ModelGateway 演进；
- 现有单元测试全部保持通过；除本文明确要求改变的行为外，现有页面与 IPC 行为保持不变；
- 本规格只新增一个数据库迁移步骤（v7，创建应用设置表），批次 E、F 的数据库版本号相应顺延为 v8、v9。

## Glossary

- **Desktop_App**：心流桌面应用整体。
- **Renderer_UI**：渲染进程中的界面（src/renderer）。
- **IPC_Layer**：src/main/ipc*.ts 中的 IPC handler，以及 src/main/ipc-errors.ts 的错误转换。
- **App_Shell**：src/main/index.ts 中的应用生命周期管理，包括窗口、托盘与退出。
- **Main_Window**：加载应用界面的主窗口；测量窗口、长图导出窗口与登录窗口不属于 Main_Window。
- **Composition_Root**：主进程中集中创建全部服务实例的位置。
- **Task_Runner**：本规格新增的主进程任务执行器，负责获取锁与槽位、登记任务台账、广播 GenerationEvent、传递取消信号和归类结果。
- **Generation_Registry**：src/main/services/generation-registry.ts，管理锁、并发槽位与取消。
- **Task_Ledger**：generation_tasks 与 generation_results 两张表及其读写方法，即任务台账。
- **Generation_Outcome**：src/main/services/generation-outcome.ts，把任务返回值归类为任务台账状态。
- **Lock_Key**：标识互斥范围的字符串，例如 article:<文章 ID>、ui:<模块>；持有相同 Lock_Key 的任务不能同时运行。
- **UI_Task**：Renderer_UI 通过 IPC 发起的生成任务。
- **Background_Task**：主进程代码直接通过 Task_Runner 发起、不经过 IPC 的生成任务。
- **Active_Work**：Task_Runner 中运行或排队的任务、配图子任务、配图队列中运行的作业，以及进行中的公众号操作。
- **Model_Gateway**：src/main/gateway/model-gateway.ts 中的 ModelGateway。
- **Provider_Limiter**：Model_Gateway 内按供应商限制同时在途请求数的组件。
- **Circuit_Breaker**：按供应商统计连续失败次数并暂停调用的组件。
- **Usage_Guard**：按用量上限放行或拒绝模型调用的组件。
- **Settings_Store**：本规格新增的应用设置表 app_settings 及其读写方法。
- **Model_Route_Store**：在 Settings_Store 中按环节保存默认模型、并解析当前可用模型的组件。
- **Migration_Runner**：src/main/db/migrations.ts 的 applyPendingMigrations，以及 AppDatabase.migrate 中执行迁移步骤的逻辑。
- **App_Database**：src/main/database.ts 中的 AppDatabase。
- **Workflow_Repository**：src/main/repositories/workflow-repository.ts，其中 assertSaved 检查未保存草稿。
- **Unsaved_Draft**：work_drafts 中内容与文章当前版本不一致的工作草稿。
- **Article_Generator**：src/main/services/article-generator.ts 中的 ArticleGenerator。
- **Markdown_Normalizer**：article-generator.ts 中的 normalizeMarkdown。
- **Framework_Generator**：src/main/services/framework-generator.ts 中的 FrameworkGenerator。
- **Layout_Plan_Service**：src/main/services/layout-plan-service.ts 中的 LayoutPlanService。
- **Article_Layout_Service**：src/main/services/article-layout-service.ts 中的 ArticleLayoutService。
- **Review_Service**：src/main/services/review-service.ts 中的 ReviewService。
- **Visual_Pack_Generator**：src/main/services/visual-pack-generator.ts 中的 VisualPackGenerator。
- **Visual_Asset_Service**：src/main/services/visual-asset-service.ts 中的 VisualAssetService。
- **Title_Digest_Service**：src/main/services/title-digest-service.ts 中的 TitleDigestService。
- **Wechat_Publish_Service**：src/main/services/wechat-publish-service.ts 中的 WechatPublishService。
- **Workspace_Service**：src/main/services/workspace-service.ts 中负责导出、备份与恢复的 WorkspaceService。
- **Operation_Gate**：src/main/services/operation-gate.ts 中的 OperationGate。
- **Render_Checker**：src/main/services/layout-render-check.ts，用隐藏窗口测量排版的实际渲染结果。
- **Main_Log**：主进程日志文件 <userData>/logs/main.log。
- **Handoff_Doc**：docs/HANDOFF-2026-11-28-批次E与批次F.md。

## Requirements

### Requirement 1: 成稿完成判定与标题规范化

**User Story:** 作为内容创作者，我希望内容可用的成稿不会因为缺少结束标记或标题前多了一句话就被判失败，以便更快拿到可编辑的文章。

#### Acceptance Criteria

1. WHEN 模型返回的内容非空，且 finish_reason 缺失或不属于 stop、end_turn、length、max_tokens、content_filter、refusal 之一, THE Article_Generator SHALL 把该候选保存为文章，在生成结果中保留 completion 值 unverified，并在结果消息中写入「未确认结束标记，请核对内容是否完整」。
2. WHEN finish_reason 为 length 或 max_tokens, THE Article_Generator SHALL 保持现有行为：候选记为失败，completion 记为 truncated，已收到的内容保留并可续写。
3. WHEN finish_reason 为 content_filter 或 refusal, THE Article_Generator SHALL 保持现有行为：候选记为失败，completion 记为 blocked。
4. THE Markdown_Normalizer SHALL 把「一级标题行」定义为：去掉行首最多 3 个空格后，由一个 # 号、至少一个空格或制表符、再接非空文字组成的行；## 及更低级别的标题不算一级标题行。
5. WHEN 模型输出在第一个一级标题行之前还有非空白文字, THE Markdown_Normalizer SHALL 删除第一个一级标题行之前的全部文字，THE Article_Generator SHALL 在结果消息中写入「已移除标题前的前言」。
6. IF 去除前言后正文的最后一个非空行只包含三个反引号（代码围栏结束标记）, THEN THE Markdown_Normalizer SHALL 删除该行。
7. IF 模型输出中没有任何一级标题行, THEN THE Markdown_Normalizer SHALL 在正文开头插入一行一级标题，标题文字依次取以下第一个非空值：改稿时原文的一级标题、所选框架的主题（manualTopic）、所选框架关联选题的种子关键词、「未命名文章」；THE Article_Generator SHALL 在结果消息中写入「已自动补充标题」。
8. WHEN 模型输出整体包在一个 markdown 代码围栏中，且围栏内以一级标题行开头, THE Markdown_Normalizer SHALL 保持现有行为，只输出围栏内的内容，不写入任何提示。
9. WHEN 一个候选同时产生多条提示, THE Article_Generator SHALL 用分号把这些提示与现有的润色摘要连接后写入结果消息。

### Requirement 2: 排版方案未匹配时如实记为失败

**User Story:** 作为内容创作者，我希望模型没有给出排版方案时任务台账如实显示失败，以便我不会误以为排版已经就绪。

#### Acceptance Criteria

1. WHEN Layout_Plan_Service 返回的结果中 extractionMatched 为 false, THE Generation_Outcome SHALL 把该任务归类为 failed，detail 为「模型未输出约定的排版方案」。
2. WHEN 上述任务结束, THE Task_Ledger SHALL 记录状态 failed，发给 Renderer_UI 的 GenerationEvent 的 status 为 failed。
3. WHEN extractionMatched 为 false, THE Layout_Plan_Service SHALL 仍把结果和警告返回给调用方，排版页现有的展示和手动编辑方案的流程保持不变。
4. WHEN Layout_Plan_Service 返回的结果中 extractionMatched 为 true, THE Generation_Outcome SHALL 保持现有的归类结果。

### Requirement 3: 未保存草稿的可区分错误

**User Story:** 作为后续流水线的开发者，我希望「文章有未保存的草稿」是一个可以识别的错误类型，以便流水线把它当作「等待用户处理」而不是失败。

#### Acceptance Criteria

1. IF 目标文章存在 Unsaved_Draft, THEN THE Workflow_Repository SHALL 在 assertSaved 中抛出 UnsavedDraftError，该错误携带文章 ID。
2. THE Workflow_Repository SHALL 让 UnsavedDraftError 的错误消息与现有 assertSaved 的错误消息完全相同。
3. WHEN UnsavedDraftError 经 IPC 返回渲染进程, THE IPC_Layer SHALL 让 Renderer_UI 显示与现在相同的提示文字。
4. THE Review_Service、Visual_Pack_Generator、Layout_Plan_Service、Article_Layout_Service、Wechat_Publish_Service 与 Workspace_Service SHALL 在现有调用 assertSaved 的位置保持原有的检查时机与结果。

### Requirement 4: 迁移执行器的事务与备份

**User Story:** 作为应用维护者，我希望每个数据库迁移步骤要么完整生效、要么完全不生效，并且迁移前有可以回退的备份，以便后续建表和重建表不会损坏已有数据。

#### Acceptance Criteria

1. WHEN Migration_Runner 执行一个迁移步骤, THE Migration_Runner SHALL 在同一个事务中执行该步骤并写入它的版本号。
2. IF 迁移步骤执行时抛出异常, THEN THE Migration_Runner SHALL 回滚该步骤的全部改动，让数据库版本号停在上一个已完成的版本，并把异常抛给 App_Database 的调用方。
3. WHEN 打开的数据库已有业务表且存在待执行的迁移步骤, THE Migration_Runner SHALL 在执行第一个待执行步骤之前，把数据库备份为同目录下的 <数据库文件名>.pre-v<本次将达到的版本号> 文件。
4. WHEN 迁移前备份创建完成, THE Migration_Runner SHALL 只保留版本号最大的 3 份 .pre-v 备份并删除其余同类备份，且不删除 .pre-optimization 与 .pre-restore 文件。
5. IF 迁移前备份失败, THEN THE Migration_Runner SHALL 不执行任何迁移步骤，并抛出错误。
6. WHEN 数据库是新建的（不存在业务表）或位于内存中, THE Migration_Runner SHALL 不创建迁移前备份。
7. WHERE 迁移步骤声明需要关闭外键约束, THE Migration_Runner SHALL 在开启事务之前关闭外键约束，在提交之前执行 PRAGMA foreign_key_check，并在步骤结束后（无论成功或失败）恢复外键约束。
8. IF 上述 PRAGMA foreign_key_check 返回任何违例, THEN THE Migration_Runner SHALL 回滚该步骤，并抛出包含违例表名的错误。
9. WHEN 一个声明需要关闭外键约束的步骤删除并重建被其他表引用的父表, THE Migration_Runner SHALL 保证引用该父表的子表行不被级联删除；以「重建 publish_channels 后 publish_channel_secrets 与 publications 的行数和内容不变」的单元测试验证。
10. THE Migration_Runner SHALL 让现有 v4、v5、v6 步骤在新库与旧库上的执行结果保持不变。

### Requirement 5: 应用设置的持久化

**User Story:** 作为后续流水线的开发者，我希望主进程有一处持久化的应用设置，以便并发、用量上限和各环节默认模型在应用重启和备份恢复后都能保留。

#### Acceptance Criteria

1. THE Migration_Runner SHALL 通过新的迁移步骤 v7 创建 Settings_Store 的数据表 app_settings，每行包含设置键、JSON 值与更新时间。
2. THE Settings_Store SHALL 提供按键读取、写入与删除设置的方法；读取不存在的键时返回调用方给定的默认值。
3. IF 某个设置值无法解析或不符合该设置的校验规则, THEN THE Settings_Store SHALL 返回该设置的默认值，并在 Main_Log 中记录一次警告。
4. THE Workspace_Service SHALL 让 app_settings 随数据库一起进入备份，并在恢复后生效。
5. THE Handoff_Doc SHALL 把批次 E 与批次 F 的数据库版本号分别更新为 v8 与 v9。

### Requirement 6: 主进程任务执行器不依赖 IPC

**User Story:** 作为后续流水线的开发者，我希望主进程能不经过渲染进程就运行创作任务，并和界面操作共用一套台账、锁与取消，以便编排器可以直接驱动各环节，同时任务中心看得到后台任务。

#### Acceptance Criteria

1. THE Composition_Root SHALL 创建全部主链路服务实例，并提供给 IPC_Layer 与 Task_Runner 共同使用；IPC_Layer 不再自行创建 Title_Digest_Service、Url_Material_Service、Content_Import_Service、Visual Studio 服务及其队列等服务实例。
2. THE Task_Runner SHALL 提供一个运行任务的方法，入参为 domain、Lock_Key、任务标签和一个接收 AbortSignal 的任务函数，且不接收 IpcMainInvokeEvent 或 webContents。
3. WHEN 一个任务通过 Task_Runner 运行, THE Task_Runner SHALL 登记 Task_Ledger、按 Generation_Outcome 归类结果、写回 generation_results，行为与现有 runGeneration 一致。
4. WHEN 一个任务开始、结束或失败, THE Task_Runner SHALL 向全部存活窗口广播对应的 GenerationEvent；GenerationEvent 的字段结构与现有协议保持兼容，Renderer_UI 现有订阅无需改动即可继续工作。
5. THE IPC_Layer SHALL 把现有 runGeneration 改为调用 Task_Runner，所有现有生成类 IPC 的可见行为（返回值、流式事件、冲突提示、取消语义）保持不变。
6. WHEN 调用方请求按 taskId 或按 domain 取消, THE Task_Runner SHALL 中止对应任务的 AbortSignal，并保持现有「取消后保留已完成结果」的归类。
7. WHEN Background_Task 与 UI_Task 同时存在, THE Task_Runner SHALL 用同一套 Task_Ledger、锁与广播机制管理它们，不区分来源。

### Requirement 7: 任务级锁与并发槽位

**User Story:** 作为内容创作者，我希望不同文章的任务可以同时进行、同一篇文章的任务不会互相打架，以便批量生产时不会被一把全局锁卡住。

#### Acceptance Criteria

1. THE Generation_Registry SHALL 保留现有 beginGeneration(domain, label?) 与 endGeneration(domain) 的签名与语义，供现存调用方继续使用。
2. THE Generation_Registry SHALL 新增按 Lock_Key 的互斥：持有相同 Lock_Key 的任务同一时刻只能有一个在运行，不同 Lock_Key 的任务可以并行。
3. WHEN 两个任务的 Lock_Key 都形如 article:<文章 ID> 且文章 ID 不同, THE Generation_Registry SHALL 允许二者同时运行。
4. WHEN 一个任务请求的 Lock_Key 正被占用, THE Generation_Registry SHALL 以现有 GenerationConflictError 的类型和提示风格拒绝该任务。
5. THE Generation_Registry SHALL 提供按类别（文本类、生图类）的并发槽位池，槽位上限从 Settings_Store 读取，默认文本类 3、生图类 2。
6. WHEN 运行中的同类任务数量已达槽位上限, THE Generation_Registry SHALL 让新任务等待空闲槽位，而不是直接失败。
7. THE Generation_Registry SHALL 在任务结束时只释放该任务自己持有的 Lock_Key 与槽位，不影响其他任务持有的锁。
8. IF 获取锁或登记台账之后、任务开始执行之前发生异常, THEN THE Task_Runner SHALL 释放已获取的 Lock_Key 与槽位，不残留到下次运行。
9. THE Generation_Registry SHALL 保持 cancelAllGenerations 在退出前中止全部在途任务的现有行为。

### Requirement 8: 「挑选与应用」下沉到服务层

**User Story:** 作为后续流水线的开发者，我希望每一个「挑选结果并应用」的动作在主进程都有可直接调用的服务方法，以便编排器不依赖界面就能把一篇文章推进到下一环，同时现有页面行为不变。

#### Acceptance Criteria

1. THE Title_Digest_Service SHALL 提供一个方法，把指定候选标题写入文章正文的一级标题、把摘要写入该文章的发布表单，并沿用文章当前版本（currentVersionId），产生的新版本与现有手动操作一致。
2. THE Article_Generator 或 Review_Service SHALL 提供一个方法，承担现有 articles:adopt-candidate（ipc.ts 内）的全部逻辑：校验归属与期望版本、在事务内把候选并入原文、复制证据、标记评审候选已采纳。
3. THE Article_Layout_Service SHALL 提供一个方法，接收文章 ID、平台与排版方案，在服务内完成主题存在性校验后创建排版稿；现有 layouts:create 的主题校验结果不变。
4. THE Visual_Asset_Service SHALL 提供一个方法，按配图方案批量生成尚未出图的插图与封面并选定封面资产，供主进程直接调用。
5. THE Wechat_Publish_Service SHALL 在 pushDraft 内部、对平台为 wechat 的排版稿执行推送前渲染级检测；IF 检测发现问题, THEN 终止推送并抛出含问题说明的错误。
6. WHEN 上述服务方法被 IPC_Layer 调用, THE IPC_Layer SHALL 改为委托这些服务方法，且每个相关 IPC 的可见行为（入参校验、返回值、错误提示、版本冲突语义）保持不变。
7. WHERE 某个服务方法会修改文章正文版本, THE 对应服务 SHALL 保持现有的期望版本校验，版本不符时以现有语义拒绝。

### Requirement 9: 按供应商限流与退避

**User Story:** 作为内容创作者，我希望批量生产时并发请求受控、遇到限流会自动等待重试，以便不会因为短时间打爆供应商而大面积失败。

#### Acceptance Criteria

1. THE Provider_Limiter SHALL 按供应商与类别（文本、生图）限制同时在途的模型请求数，上限从 Settings_Store 读取，缺省文本 6、生图 3（高于任务级并发槽位，使批量任务占满时界面上的快捷操作仍能执行）；连接测试与参考图上传不受此限制。
2. WHEN 某供应商在途请求已达上限, THE Provider_Limiter SHALL 让后续该供应商的请求排队等待，而不是直接失败。
3. WHEN 模型返回 HTTP 429 或 5xx 且响应带 Retry-After, THE Model_Gateway SHALL 按 Retry-After 指定的时长等待后重试；IF 指定时长超过 60 秒, THEN THE Model_Gateway SHALL 不再自动重试，并在错误信息中说明供应商要求等待的时长。
4. WHEN 模型返回 HTTP 429 且响应不带 Retry-After, THE Model_Gateway SHALL 使用指数退避加随机抖动等待后重试，单次等待不超过 60 秒。
5. THE Model_Gateway SHALL 对 429 与 5xx 最多重试 5 次，对超时与连接类网络错误保持现有的最多 2 次，对同步生图端点保持最多 2 次；IF 429 的报文表明额度或余额已耗尽, THEN THE Model_Gateway SHALL 不重试。
6. WHEN 重试次数用尽仍为 429, THE Model_Gateway SHALL 抛出 RateLimitError，错误信息说明是限流失败且可稍后重试。
7. WHEN 请求在等待或退避期间收到取消信号, THE Model_Gateway SHALL 立即中止等待并抛出 CancelledError。
8. THE Model_Gateway SHALL 保持现有流式空闲超时、整体超时与非流式回退行为不变。

### Requirement 10: 用量上限

**User Story:** 作为内容创作者，我希望能给 AI 调用设花费或用量上限，以便无人值守批量跑的时候成本不会失控。

#### Acceptance Criteria

1. THE Settings_Store SHALL 保存用量上限配置：是否启用、每日上限、单个任务上限，以及用于估算金额的文本参考单价；默认不启用。
2. WHERE 用量上限未启用, THE Usage_Guard SHALL 放行全部模型调用，Desktop_App 行为与现在一致。
3. WHERE 用量上限已启用, THE Usage_Guard SHALL 在每次模型调用前，基于 model_calls 台账与参考单价估算「当日已用量」和「当前任务已用量」。
4. IF 某条模型的参考单价缺失, THEN THE Usage_Guard SHALL 对该模型改用 token 数上限进行判断。
5. IF 一次调用预计会使当日已用量或当前任务已用量超过对应上限, AND 该调用属于 Background_Task, THEN THE Usage_Guard SHALL 拒绝该调用，让任务以状态 failed、detail「因超出用量上限暂停」结束。
6. IF 一次调用预计会超过上限, AND 该调用属于 UI_Task, THEN THE IPC_Layer SHALL 先向 Renderer_UI 返回需要用户确认的提示，仅在用户确认后继续。
7. WHEN 用量上限已启用并统计当日用量, THE Usage_Guard SHALL 以应用所在时区的自然日为「当日」的边界。

### Requirement 11: 供应商熔断

**User Story:** 作为内容创作者，我希望某个供应商持续出错时自动暂停一会儿，以便失败不会一条接一条地刷屏、浪费额度。

#### Acceptance Criteria

1. THE Circuit_Breaker SHALL 按供应商统计连续失败次数；一次成功调用把该供应商的连续失败计数清零。
2. WHEN 同一供应商连续失败达到 5 次, THE Circuit_Breaker SHALL 把该供应商标记为熔断，持续 5 分钟。
3. WHILE 某供应商处于熔断状态, THE Circuit_Breaker SHALL 拒绝向该供应商发起新的模型调用，并抛出说明「供应商暂时熔断，请稍后重试」的错误。
4. THE Circuit_Breaker SHALL 不把 CancelledError 计入连续失败次数。
5. WHEN 熔断时长到期, THE Circuit_Breaker SHALL 允许该供应商的调用再次尝试。
6. THE Circuit_Breaker SHALL 让连续失败阈值与熔断时长可从 Settings_Store 读取，缺省分别为 5 次与 5 分钟。

### Requirement 12: 环节默认模型可在主进程解析

**User Story:** 作为后续流水线的开发者，我希望主进程能知道每个环节默认用哪个模型，以便无人值守运行时不必依赖界面来指定模型。

#### Acceptance Criteria

1. THE Model_Route_Store SHALL 在 Settings_Store 中按环节标识（如 article.generate、framework.generate、layout.plan、review、visual.generate、topic.generate、article.titles-digest）保存默认的供应商与模型。
2. WHEN Renderer_UI 中某环节的模型选择发生变化, THE Renderer_UI SHALL 通过 IPC 把该环节的供应商与模型同步写入 Model_Route_Store。
3. THE Model_Route_Store SHALL 提供按环节解析默认模型的方法；解析时只返回当前已启用、具备所需能力、且凭据可用的模型。
4. IF 某环节没有已保存的默认模型，或已保存的模型当前不可用, THEN THE Model_Route_Store SHALL 回退到该能力类别下任一可用模型；IF 没有任何可用模型, THEN 返回空并由调用方按现有「未配置模型」的方式处理。
5. THE Renderer_UI SHALL 保留现有按环节记忆模型的本地体验，用户在各环节看到的默认选择不变。
6. THE Model_Route_Store SHALL 不改变现有生成类 IPC 仍接收显式 providerId 与 model 的入参契约。

### Requirement 13: 关窗后台驻留与托盘退出

**User Story:** 作为内容创作者，我希望关掉窗口时正在跑的任务还能继续，并能从托盘重新打开或退出，以便无人值守期间不会因为手滑关窗就前功尽弃。

#### Acceptance Criteria

1. WHEN 用户关闭 Main_Window 且此时存在 Active_Work, THE App_Shell SHALL 隐藏 Main_Window、保持应用进程运行、保持任务继续执行，而不退出应用。
2. WHILE 应用在后台运行, THE App_Shell SHALL 显示一个托盘图标，其菜单至少包含「显示窗口」与「退出」两项。
3. WHEN 用户点击托盘的「显示窗口」或点击托盘图标, THE App_Shell SHALL 重新显示并聚焦 Main_Window。
4. WHEN 用户关闭 Main_Window 且此时不存在 Active_Work, THE App_Shell SHALL 保持现有行为，直接退出应用（macOS 除外，与现状一致）。
5. WHEN 用户从托盘选择「退出」且此时存在 Active_Work, THE App_Shell SHALL 先向用户确认；仅在用户确认后，取消全部 Active_Work 并退出。
6. WHEN 用户从托盘选择「退出」且此时不存在 Active_Work, THE App_Shell SHALL 直接退出。
7. WHEN 应用退出, THE App_Shell SHALL 保持现有 before-quit 清理顺序：取消全部在途任务、释放测量窗口、停止内嵌热点服务、关闭数据库。

### Requirement 14: 备份恢复与后台任务互斥

**User Story:** 作为内容创作者，我希望恢复数据时不会和正在跑的后台任务抢数据库，以便备份与恢复始终安全一致。

#### Acceptance Criteria

1. WHEN Task_Runner 运行任务, THE Task_Runner SHALL 让该任务在 Operation_Gate 登记为进行中的操作，使 Operation_Gate 能感知 Background_Task 与 UI_Task。
2. WHILE 数据恢复正在进行, THE Operation_Gate SHALL 阻止任何新任务开始，与现有「正在备份或恢复数据，请稍后再操作」的语义一致。
3. WHEN 用户发起数据恢复且此时存在 Active_Work, THE IPC_Layer SHALL 先向用户返回需要确认的提示；仅在用户确认后，取消全部 Active_Work，等待它们结束，再执行恢复。
4. THE Workspace_Service SHALL 在没有进行中写操作的时刻替换数据库文件，恢复过程保持现有的失败自动回退（.pre-restore）行为。
5. WHEN 执行备份, THE Workspace_Service SHALL 使用一致性快照（现有 VACUUM INTO 方式），允许与正在运行的任务并存而不损坏数据。

### Requirement 15: 补齐取消信号

**User Story:** 作为内容创作者，我希望点「取消」能真正停下每一种生成，以便取消后立刻可以重试、不会卡在旧任务上。

#### Acceptance Criteria

1. WHEN Layout_Plan_Service 调用 Model_Gateway, THE Layout_Plan_Service SHALL 把取消信号传入调用，使取消能中止首轮排版方案请求。
2. WHEN Framework_Generator 执行预研搜索, THE Framework_Generator SHALL 把取消信号传入搜索调用，使取消能中止预研。
3. THE Model_Gateway SHALL 让 chat 调用遵守 UnifiedRequest.signal 的契约：收到取消信号时中止请求并抛出 CancelledError。
4. THE 选区改写（articles:revise-selection）与标题摘要（articles:generate-titles）IPC SHALL 通过 Task_Runner 运行，具备取消信号与台账登记，并受并发槽位约束。
5. WHEN 任一上述调用在等待或执行中收到取消, THE 对应组件 SHALL 停止后续模型请求并释放其 Lock_Key 与槽位。

### Requirement 16: 重启后回收残留任务状态

**User Story:** 作为内容创作者，我希望应用崩溃或重启后不会留下永远「进行中」的任务，以便任务中心的状态始终可信。

#### Acceptance Criteria

1. WHEN App_Database 打开时发现 review_tasks 中存在 status 为 running 且关联了评审角色的行, THE App_Database SHALL 把这些行标记为失败（failed），并写入说明「应用重启中断，可重新发起评审」；未关联角色的手动评审任务以 running 表示等待录入问题，保持原状。
2. THE App_Database SHALL 保持现有把 generation_tasks 中 running 行标记为 interrupted 的行为。
3. THE Desktop_App SHALL 保持现有对 creation_results、image_tasks、配图队列作业在重启后的恢复行为不变。
4. WHEN 回收完成, THE Task_Ledger 与评审列表 SHALL 不再出现因上次进程中断而残留的 running 状态。

### Requirement 17: 无人值守兜底

**User Story:** 作为内容创作者，我希望后台长时间运行时，单个异常或渲染检测卡死不会拖垮整个应用，以便无人值守期间保持稳定。

#### Acceptance Criteria

1. THE App_Shell SHALL 注册进程级的未处理 Promise 拒绝与未捕获异常处理器。
2. WHEN 发生未处理的 Promise 拒绝或未捕获异常, THE App_Shell SHALL 把错误写入 Main_Log，并保持应用进程不退出。
3. IF 该异常可归属到某个正在运行的任务, THEN THE Task_Runner SHALL 把该任务标记为 failed 并释放其 Lock_Key 与槽位。
4. THE Render_Checker SHALL 串行执行渲染检测，一次只处理一个检测请求。
5. WHEN 单次渲染检测超过 30 秒未返回, THE Render_Checker SHALL 以超时结束该次检测并释放占用，不无限期挂起。
6. IF 测量窗口已销毁或加载失败, THEN THE Render_Checker SHALL 重建测量窗口后再执行检测。
7. THE Render_Checker SHALL 保持现有「检测到渲染问题即阻止推送」的判定结果不变。

### Requirement 18: 评审与配图注入账号上下文

**User Story:** 作为矩阵号运营者，我希望评审和配图也遵守文章所属账号的定位与红线，以便多账号产出不串味、不碰红线。

#### Acceptance Criteria

1. WHEN Review_Service 为某文章发起某个角色的评审, AND 该文章关联了账号, THE Review_Service SHALL 在该角色请求中注入该账号的定位字段与红线。
2. THE Review_Service SHALL 不在评审请求中注入账号标杆样文，且注入后的请求仍受现有 contextBudget 约束。
3. WHEN Visual_Pack_Generator 为某文章生成配图方案, AND 该文章关联了账号, THE Visual_Pack_Generator SHALL 在请求中注入该账号的定位字段与红线。
4. WHERE 文章未关联账号, THE Review_Service 与 Visual_Pack_Generator SHALL 保持与现在一致的行为，不注入账号上下文。
5. THE Review_Service 与 Visual_Pack_Generator SHALL 按文章自身关联的账号注入，而不是按界面「当前账号」。
