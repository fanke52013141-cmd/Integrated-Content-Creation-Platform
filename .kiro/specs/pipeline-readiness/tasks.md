# Implementation Plan

## Overview

任务按「先独立低风险修复，再搭基座，再改造执行链，最后收尾」的顺序排列。除明确要求改变的行为外，保持现有页面与 IPC 行为不变、现有单测全绿。每个任务都应以验收命令跑绿收尾：

    npm.cmd run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm.cmd test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm.cmd run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node scripts/smoke-workflow.mjs

## Task Dependency Graph

依赖关系（A <- B 表示 A 依赖 B）：

- 1、2、3、4、5：独立，无前置，可并行推进（面向「快速成稿」与多账号隔离的低风险修复）
- 6 Settings_Store/v7：基座，被 8、10、12、13 依赖
- 7 Migration_Runner：基座（与 6 同属迁移层，建议先 6 后 7）
- 8 Generation_Registry <- 6
- 9 Composition_Root + Task_Runner <- 8、2
- 10 限流与 Retry-After <- 6
- 11 熔断 <- 6、10
- 12 用量上限 <- 6、10
- 13 Model_Route_Store <- 6
- 14 服务层下沉 <- 9（松依赖，也可在 9 前以纯重构方式先做）
- 15 取消补齐 <- 9、10
- 16 托盘与关窗驻留 <- 9
- 17 备份恢复互斥 <- 9
- 18 渲染检测与进程兜底 <- 9（归属任务标失败部分）
- 19 收尾与全量验收 <- 以上全部

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2", "3", "4", "5", "6"] },
    { "id": 1, "tasks": ["1.2", "7", "8", "10", "13"] },
    { "id": 2, "tasks": ["9.1", "9.2", "11", "12"] },
    { "id": 3, "tasks": ["14", "15", "16", "17", "18"] },
    { "id": 4, "tasks": ["19"] }
  ]
}
```

## Tasks
- [x] 1. 成稿完成判定与标题规范化
  - [x] 1.1 把 normalizeMarkdown 重写为可单测的纯函数：返回 { markdown, notes }；实现一级标题行判定（去行首至多 3 空格后匹配单个 # 加空白加非空）、整体围栏保持、前言剥离、尾部围栏清理、无标题时按 fallbackTitle 补标题；调用方按「改稿原标题→框架 manualTopic→选题种子词→未命名文章」解析 fallbackTitle 传入
  - 为上述每条分支与「幂等」写单测（可加基于属性的用例：任意前言 + 任意一级标题）
  - _Requirements: 1.4, 1.5, 1.6, 1.7, 1.8_
  - _Properties: P5_
  - [x] 1.2 调整 contentCompletion 与 article-generator 的 executePrepared：completion 为 unverified 时按成功落库并把「未确认结束标记，请核对内容是否完整」并入结果消息；length/max_tokens 仍记 truncated 失败、content_filter/refusal 仍记 blocked 失败；多条提示用分号连接
  - 补单测：unverified 落库成功且带提示、截断与拒绝仍失败
  - _Requirements: 1.1, 1.2, 1.3, 1.9_
  - _Properties: P6_

- [x] 2. 排版空方案如实记为失败
  - 在 generation-outcome.ts 增加识别：结果含 plan 字段且 extractionMatched 为 false 时归类 failed、detail「模型未输出约定的排版方案」；extractionMatched 为 true 时归类不变
  - LayoutPlanService.generate 仍原样返回结果与警告，排版页展示与手动编辑流程不改
  - 补单测覆盖 true/false 两种归类
  - _Requirements: 2.1, 2.2, 2.3, 2.4_

- [x] 3. 未保存草稿的可区分错误
  - 新增 UnsavedDraftError（携带 articleId，message 与现有 assertSaved 文案逐字相同）；assertSaved 改为抛该类
  - 确认 ipc-errors.ts 的 toFriendlyIpcError 对其消息透传与普通 Error 一致，渲染层提示文字不变
  - 复核 Review/VisualPack/LayoutPlan/ArticleLayout/WechatPublish/Workspace 的调用点时机与结果不变
  - 补单测：有未保存草稿时抛 UnsavedDraftError 且 message 不变
  - _Requirements: 3.1, 3.2, 3.3, 3.4_

- [x] 4. 评审与配图注入账号上下文
  - ReviewService.run 按 article.accountId 取账号，用 serializeAccountXml(fields, redlines, { memoryLimit }) 不传 samples 注入该角色请求，注入后仍过 contextBudget
  - VisualPackGenerator.generate 同样按 article.accountId 注入定位与红线
  - 两者都用文章自身 accountId（非界面当前账号）；无账号时行为不变
  - 补单测：有账号注入定位红线且不含样文、无账号不变、按文章账号而非当前账号
  - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5_
  - _Properties: P12_

- [x] 5. 重启回收残留评审任务
  - 在 AppDatabase.migrate 收尾处新增 markInterruptedReviewTasks：把 review_tasks 中 status=running 的行置为 failed 并写入「应用重启中断，可重新发起评审」；保持 generation_tasks 的 interrupted 与其它恢复不变
  - 补单测：重启后 running 评审任务被回收为 failed 带说明
  - _Requirements: 16.1, 16.2, 16.3, 16.4_
  - _Properties: P4_
- [x] 6. Settings_Store 与迁移 v7
  - 新增迁移步骤 v7 建表 app_settings(key, value_json, updated_at)
  - 新增 settings-repository.ts：get(key, schema, fallback) / set / remove；get 对缺失键、坏 JSON、不合法值返回 fallback 并在 Main_Log 记一次 warn
  - 定义设置键目录与各自 zod schema 和默认值：concurrency、provider-concurrency、usage-limit、circuit-breaker、model-route:<stage>
  - 补单测：读写往返、坏值回退默认并告警
  - _Requirements: 5.1, 5.2, 5.3, 5.4_
  - _Properties: P14_

- [x] 7. Migration_Runner 事务化、迁移前备份与关外键重建
  - MigrationStep 增加可选 foreignKeysOff；applyPendingMigrations 逐步执行：普通步骤 BEGIN IMMEDIATE→up→recordVersion→COMMIT，异常 ROLLBACK 并停在上一版本
  - foreignKeysOff 步骤：BEGIN 前 PRAGMA foreign_keys=OFF → BEGIN→up→foreign_key_check（有违例回滚并抛含表名错误）→recordVersion→COMMIT，finally 恢复 foreign_keys=ON
  - AppDatabase.migrate：执行首个待执行步骤前，对已有业务表的非内存库备份为 <db>.pre-v<目标最高版本>；备份失败则不迁移并抛错；备份后仅保留版本号最大的 3 份 .pre-v*，不动 .pre-optimization/.pre-restore
  - 补单测：步骤异常回滚且版本停留；foreignKeysOff 步骤重建一张被引用父表后子表零丢失、foreign_key_check 违例回滚；.pre-v 备份生成与保留 3 份；内存库不备份；v4/v5/v6 结果不变
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10_
  - _Properties: P7, P8_

- [x] 8. Generation_Registry 任务级锁与并发槽位
  - 新增 acquire({domain, lockKey, category, label}): Promise<Lease>：同 lockKey 被占抛 GenerationConflictError；按类别计数信号量，满则 await 空位；Lease.release 只释放自身 lockKey 与槽位
  - 槽位上限读 Settings_Store（text 默认 3、image 默认 2）
  - 保留 beginGeneration(domain,label?)/endGeneration/beginGenerationChild/cancelGeneration/cancelAllGenerations 旧签名与语义；beginGeneration 实现为同 domain 即冲突的同步快捷路径
  - 补单测：同 lockKey 冲突、不同 article 并行、槽位满排队、释放只影响自身、beginGeneration 旧语义不变
  - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9_
  - _Properties: P1, P2, P3_

- [x] 9. Composition_Root 与 Task_Runner
  - [x] 9.1 新增 composition-root.ts 的 createAppContainer(dataPath)：集中创建 database、settings、gateway、modelRoutes、各服务与 taskRunner；把现在在 registerIpc/registerVisualStudioIpc 内部 new 的 TitleDigest/UrlMaterial/ContentImport/VisualStudio 服务与队列上移到容器；提供 hasActiveWork() 聚合与 dispose()；index.ts 改为调用它，registerIpc 只接收容器
  - _Requirements: 6.1, 6.7_
  - [x] 9.2 新增 task-runner.ts：run({domain, lockKey, category, label, taskId}, task(signal)) 复刻现有 runGeneration 全部语义（台账登记、ProviderConfigError 删行、Generation_Outcome 归类、写 generation_results、cancelled/failed 落终态）；用注入的 Broadcaster 向 BrowserWindow.getAllWindows 的未销毁 webContents 广播 GenerationEvent（字段不变）；取锁/登记在任务开始前抛错时 finally 释放锁与槽位；提供 cancel({taskId|domain})、activeDomains()、hasActive()
  - lockKey 缺省回退为 domain 字符串
  - ipc.ts 的 runGeneration 改为 taskRunner.run 的薄包装，14 个调用点不动
  - 补单测：台账终态、ProviderConfigError 删行、广播到多 webContents、取消释放锁
  - _Requirements: 6.2, 6.3, 6.4, 6.5, 6.6_
  - _Properties: P3, P4_
- [x] 10. Model_Gateway 出站拦截：限流与 Retry-After 退避
  - 增加私有 executeOutbound(ctx, run)，chat/image/editImage/轮询/testDraft 全部经它进入；本任务先接入 Provider_Limiter（每供应商计数信号量，满则排队，上限读 Settings_Store）
  - GatewayError 增加可选 retryAfterMs；fromHttpError 读取响应头 Retry-After（秒或 HTTP-date）解析写入（需把 headers 传入 fromHttpError）
  - requestJsonWithRetry 与 requestSyncImageWithRetry 最大重试提到 5；等待优先用 retryAfterMs，否则指数退避加抖动、单次上限 60s；等待改为可取消 sleep（race signal），取消抛 CancelledError；重试用尽仍 429 抛 RateLimitError 并标注可稍后重试
  - 保持既有流式空闲超时、整体超时与非流式回退不变
  - 补单测（fake timers）：Retry-After 优先、退避有界与封顶 60s、最多 5 次、等待期可取消；限流并发上限排队
  - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8_
  - _Properties: P9, P13_

- [~] 11. Circuit_Breaker 供应商熔断
  - 新增 CircuitBreaker：guard(providerId) 熔断中抛 CircuitOpenError；onResult(providerId, ok, kind) 成功清零、失败累加、CancelledError 不计；阈值与时长读 Settings_Store（默认 5 次 / 5 分钟）
  - 在 executeOutbound 中于限流之前 guard，在 recordModelCall 附近按成败 onResult；熔断状态进程内 Map 维护
  - 补单测：连续 5 次失败后冷却期拒绝、一次成功清零、到期恢复、Cancelled 不计
  - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6_
  - _Properties: P10_

- [~] 12. Usage_Guard 用量上限
  - 新增 UsageGuard：读 Settings_Store 的 usage-limit（启用开关、每日上限、单任务上限、单任务 token 上限、文本参考单价）；默认关闭即全放行
  - precheck(ctx)：基于 model_calls 台账按 provider+model 聚合当日（本地时区自然日）与当前 task_id 的 tokens，乘参考单价估金额；单价缺失改用 token 上限；Background_Task 超限抛 UsageLimitError（Task_Runner 归 failed、detail「因超出用量上限暂停」）
  - 提供 willExceed 供 IPC 层对 UI_Task 做「需确认」而非拦截，用户确认（带 confirmed 标志）后再调用
  - 在 executeOutbound 最前做 precheck
  - 补单测：关闭全放行、后台超限抛错、UI 超限需确认、单价缺失走 token 上限、按本地自然日
  - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_
  - _Properties: P11_

- [x] 13. Model_Route_Store 与渲染层同步、单价迁移
  - 新增 model-route-store.ts：save(stage, target) 写 Settings_Store 键 model-route:<stage>；resolve(stage, capability) 只返回当前 enabled、具备能力、凭据可用的模型，不可用时回退该类别任一可用模型，皆无返回 null
  - 新增 IPC model-route:save；渲染层 useModelTarget 在选择变化时额外调用一次，localStorage 记忆与默认选择不变
  - 把数据页文本参考单价从 localStorage(moliu:ledger-text-pricing:v1) 迁到经 IPC 落 Settings_Store 的 usage-limit.textPricing，数据页界面与估算显示不变
  - 补单测：resolve 的可用性过滤与回退；save/读取往返
  - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6_
- [~] 14. 「挑选与应用」下沉到服务层
  - TitleDigestService.applyTitleAndDigest({articleId,title,digest,expectedVersionId})：改一级标题并保存（延续 currentVersionId）、写发布表单摘要
  - adoptCandidate(...)：承接现 ipc.ts articles:adopt-candidate 的事务（校验归属与版本、合并、复制证据、adoptReviewCandidate）
  - ArticleLayoutService.create 内置主题存在性校验（从 layouts:create handler 下沉）
  - VisualAssetService.generatePackImages({packId,...})：按方案批量补齐未出图插图与封面并选定封面资产
  - WechatPublishService.pushDraft 内部对 wechat 排版稿执行渲染级检测（从 ipc-publishing.ts 下沉），有问题抛错终止
  - 相关 IPC 改为薄委托，入参校验、返回值、错误与版本冲突语义不变
  - 补单测：各方法的版本冲突拒绝、主题校验、推送前检测拦截；对应 IPC 行为回归
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7_

- [~] 15. 补齐取消信号并把选区改写/标题摘要纳入 Task_Runner
  - LayoutPlanService.generate 首轮 gateway.chat 补传 signal；FrameworkGenerator 预研 search 增加并透传 signal；确认 ModelGateway.chat 全程遵守 UnifiedRequest.signal
  - articles:revise-selection、articles:generate-titles 改为经 Task_Runner.run 运行，Lock_Key 用 selection:<id>、titles:<id>（与 article:<id> 不同键），占 text 槽位、具备取消与台账
  - 补单测：各路径取消后不再发起新模型请求并释放锁
  - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5_
  - _Properties: P13_

- [~] 16. App_Shell 托盘与关窗驻留
  - 主窗口 close：hasActiveWork 为真则 preventDefault 并 hide，保持进程与任务；否则沿用现状退出（macOS 分支不变）
  - 首次进入后台创建 Tray（图标用应用图标 nativeImage；若无合适小图标则在 build 资源新增 32x32 PNG），菜单含「显示窗口」「退出」；点击托盘或「显示窗口」show+focus
  - 「退出」：hasActiveWork 为真先弹原生确认，确认后 cancelAllGenerations 再 quit；否则直接退出；引入 app.isQuitting 区分驻留与退出，before-quit 清理顺序不变
  - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7_

- [~] 17. 备份恢复与后台任务互斥
  - Task_Runner.run 的任务体经 Operation_Gate.run(op,false,channel) 登记，使其感知后台任务与界面任务；恢复进行中仍阻止新任务开始
  - app:backup-restore 流程：hasActiveWork 为真时先返回「需确认」，确认后取消全部 Active_Work、await 结束，再调 restoreBackup；restoreFrom 的 .pre-restore 回退不变；备份继续用 VACUUM INTO 一致性快照可与任务并存
  - 补单测：恢复期间拒绝新任务；备份与任务并存不损坏
  - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5_

- [~] 18. 无人值守兜底：渲染检测与进程级异常
  - Render_Checker 改串行队列（一次一个），单次 30s 超时包裹 executeJavaScript，检测前若测量窗口已销毁或上次加载失败则重建；阻止推送判定不变
  - App_Shell 在 whenReady 前注册 process.on(unhandledRejection) 与 process.on(uncaughtException)：写 Main_Log（<userData>/logs/main.log 追加），不退出；可归属任务由 Task_Runner 归 failed 并释放锁
  - 补单测：渲染检测串行与超时、窗口销毁后重建
  - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7_

- [~] 19. 收尾与全量验收
  - 更新 Handoff_Doc：批次 E 数据库版本改为 v8、批次 F 改为 v9
  - 跑全量验收命令并确保零回归：npm.cmd run typecheck; npm.cmd test; npm.cmd run build; node scripts/smoke-workflow.mjs
  - _Requirements: 5.5_

## Notes

- 本规格的并发、限流、熔断、用量、账号注入等默认值均来自 requirements.md 的待确认决策；若用户调整，多数只需改 Settings_Store 默认与少量常量。
- 任务 16 可能需要一枚 32x32 托盘图标资源；若现有应用图标无合适尺寸，在 build 资源中补充。
- 任务 13 会把文本参考单价的存储位置从渲染层 localStorage 迁到主进程 Settings_Store，数据页界面与估算显示保持不变。
- 任务 9 完成后，现有 runGeneration 成为 Task_Runner 的薄包装；后续批次 E 的编排器应直接调用 Task_Runner，不要绕过它。
- 零回归红线：现有全部单测与 node scripts/smoke-workflow.mjs 必须持续通过。
