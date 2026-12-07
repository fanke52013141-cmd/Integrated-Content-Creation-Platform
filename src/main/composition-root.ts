import { join } from 'node:path'
import { z } from 'zod'
import { AppDatabase } from './database.js'
import { ModelGateway } from './gateway/model-gateway.js'
import { PromptRegistry } from './gateway/prompt-registry.js'
import { CONCURRENCY_SETTING } from './repositories/settings-catalog.js'
import { KeyStore } from './security/key-store.js'
import { AccountGenerator } from './services/account-generator.js'
import { ArticleGenerator } from './services/article-generator.js'
import { ArticleLayoutService } from './services/article-layout-service.js'
import { ContentImportService } from './services/content-import-service.js'
import { EmbeddedHotService } from './services/embedded-hot-service.js'
import { FileMaterialService } from './services/file-material-service.js'
import { FrameworkGenerator } from './services/framework-generator.js'
import { cancelAllGenerations, setGenerationSlotLimits } from './services/generation-registry.js'
import { HotspotFilter } from './services/hotspot-filter.js'
import { HotspotService } from './services/hotspot-service.js'
import { KuaishouCookieService } from './services/kuaishou-cookie-service.js'
import { LayoutPlanService } from './services/layout-plan-service.js'
import { checkLayoutRendering, disposeLayoutRenderChecker } from './services/layout-render-check.js'
import { MaterialSearchService } from './services/material-search-service.js'
import { ModelRouteStore } from './services/model-route-store.js'
import { ReviewService } from './services/review-service.js'
import { TaskRunner, type Broadcaster } from './services/task-runner.js'
import { OperationGate } from './services/operation-gate.js'
import { TitleDigestService } from './services/title-digest-service.js'
import { TopicGenerator } from './services/topic-generator.js'
import { UrlMaterialService } from './services/url-material-service.js'
import { VisualAssetService } from './services/visual-asset-service.js'
import { VisualStudioQueue } from './services/visual-studio-queue.js'
import { VisualStudioService } from './services/visual-studio-service.js'
import { WechatPublishService } from './services/wechat-publish-service.js'
import { WeiboLoginService } from './services/weibo-login-service.js'
import { WorkspaceService } from './services/workspace-service.js'
import { PublishCardStore } from './services/publish-card-store.js'
import { PublishCardGenerationService } from './services/publish-card-generation.js'

export interface AppContainerOptions {
  /** 用户数据目录：数据库、图片、备份与日志都放在这里 */
  dataPath: string
  /** 向应用窗口广播事件（生成任务生命周期、配图队列进度） */
  broadcast: Broadcaster
  /** 豆包搜索端点覆盖（测试与私有化部署用） */
  doubaoSearchEndpoint?: string
  /** 公众号接口地址覆盖（测试用），缺省为微信官方地址 */
  wechatApiBase?: string
}

export interface AppServices {
  accountGenerator: AccountGenerator
  embeddedHotService: EmbeddedHotService
  kuaishouCookieService: KuaishouCookieService
  hotspotService: HotspotService
  hotspotFilter: HotspotFilter
  topicGenerator: TopicGenerator
  materialSearchService: MaterialSearchService
  frameworkGenerator: FrameworkGenerator
  articleGenerator: ArticleGenerator
  reviewService: ReviewService
  visualAssets: VisualAssetService
  fileMaterials: FileMaterialService
  workspace: WorkspaceService
  publishCardStore: PublishCardStore
  publishCardGeneration: PublishCardGenerationService
  articleLayoutService: ArticleLayoutService
  layoutPlanService: LayoutPlanService
  wechatPublishService: WechatPublishService
  weiboLoginService: WeiboLoginService
  titleDigestService: TitleDigestService
  urlMaterials: UrlMaterialService
  contentImport: ContentImportService
  visualStudio: VisualStudioService
  visualStudioQueue: VisualStudioQueue
}

export interface AppContainer {
  dataPath: string
  imagesDir: string
  database: AppDatabase
  keyStore: KeyStore
  gateway: ModelGateway
  prompts: PromptRegistry
  modelRoutes: ModelRouteStore
  operationGate: OperationGate
  taskRunner: TaskRunner
  services: AppServices
  /** 是否仍有在途工作：运行或排队中的生成任务、配图子任务与配图队列作业、进行中的公众号操作 */
  hasActiveWork(): boolean
  /** 退出前清理：中止全部在途任务、释放测量窗口、停止内嵌热点服务、关闭数据库（与原 before-quit 顺序一致）；可重复调用 */
  dispose(): void
}

/**
 * 组合根（Composition_Root，Req 6.1）：主进程的全部服务实例只在这里创建一次。
 * IPC 层、应用外壳与后续的一键流水线都从同一个容器取服务，保证共用同一套锁、台账与事件。
 * 这里只创建对象、不启动任何后台工作（内嵌热点服务、配图队列恢复由调用方在合适时机启动）。
 */
export function createAppContainer(options: AppContainerOptions): AppContainer {
  const { dataPath, broadcast } = options
  const database = new AppDatabase(join(dataPath, 'moliu.db'))
  try {
    // 任务并发槽位上限实时读取 Settings_Store（设置损坏时回退默认 text 3 / image 2）
    setGenerationSlotLimits(() => database.settings.read(CONCURRENCY_SETTING))
    const keyStore = new KeyStore(database)
    const gateway = new ModelGateway(database, keyStore)
    const prompts = new PromptRegistry(database)
    const modelRoutes = new ModelRouteStore(database)
    prompts.seed()
    const imagesDir = join(dataPath, 'images')
    const embeddedHotService = new EmbeddedHotService()
    const kuaishouCookieService = new KuaishouCookieService(keyStore)
    const materialSearchService = new MaterialSearchService(database, keyStore, options.doubaoSearchEndpoint)
    const articleGenerator = new ArticleGenerator(database, gateway, prompts)
    const visualAssets = new VisualAssetService(database, gateway, imagesDir)
    const visualStudio = new VisualStudioService(database, gateway, visualAssets, imagesDir)
    const wechatPublishService = new WechatPublishService(database, keyStore, visualAssets, options.wechatApiBase || 'https://api.weixin.qq.com', checkLayoutRendering)
    const services: AppServices = {
      accountGenerator: new AccountGenerator(gateway, prompts),
      embeddedHotService,
      kuaishouCookieService,
      hotspotService: new HotspotService(embeddedHotService, keyStore, database, kuaishouCookieService),
      hotspotFilter: new HotspotFilter(database, gateway, prompts),
      topicGenerator: new TopicGenerator(database, gateway, prompts),
      materialSearchService,
      frameworkGenerator: new FrameworkGenerator(database, gateway, prompts, materialSearchService),
      articleGenerator,
      reviewService: new ReviewService(database, gateway, articleGenerator),
      visualAssets,
      fileMaterials: new FileMaterialService(database),
      workspace: new WorkspaceService(database, dataPath),
      publishCardStore: new PublishCardStore(join(dataPath, 'publish-cards'), {
        load: () => database.settings.get('publish-card-groups', z.string().nullable(), null),
        save: content => database.settings.set('publish-card-groups', content)
      }),
      publishCardGeneration: new PublishCardGenerationService(gateway, prompts),
      articleLayoutService: new ArticleLayoutService(database),
      layoutPlanService: new LayoutPlanService(database, gateway, prompts),
      wechatPublishService,
      weiboLoginService: new WeiboLoginService(keyStore, database),
      titleDigestService: new TitleDigestService(database, gateway, prompts),
      urlMaterials: new UrlMaterialService(database),
      contentImport: new ContentImportService(database, visualAssets),
      visualStudio,
      visualStudioQueue: new VisualStudioQueue(database, visualStudio, visualAssets, (event) => broadcast('generation:events', event))
    }
    const operationGate = new OperationGate()
    const taskRunner = new TaskRunner(database, broadcast, operationGate)
    let disposed = false
    return {
      dataPath,
      imagesDir,
      database,
      keyStore,
      gateway,
      prompts,
      modelRoutes,
      operationGate,
      taskRunner,
      services,
      hasActiveWork: () => taskRunner.hasActive() || wechatPublishService.busy,
      dispose: () => {
        if (disposed) return
        disposed = true
        cancelAllGenerations()
        disposeLayoutRenderChecker()
        void embeddedHotService.stop()
        database.close()
      }
    }
  } catch (error) {
    database.close()
    throw error
  }
}
