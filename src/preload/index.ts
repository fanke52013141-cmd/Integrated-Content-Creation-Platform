import { contextBridge, ipcRenderer } from 'electron'
import type {
  AddAccountMemoryInput,
  AddAccountPlatformInput,
  AddAccountRedlineInput,
  SaveAccountStyleSampleInput,
  AddHotFavoriteInput,
  AddSearchMaterialInput,
  AddFileMaterialInput,
  FilterHotspotsInput,
  GenerateAccountInput,
  GenerateTopicsInput,
  RetryTopicInput,
  RetryFrameworkInput,
  GenerateLayoutPlanInput,
  MoliuApi,
  MaterialSearchInput,
  ProviderDraftTestInput,
  RestoreVersionInput,
  SaveAccountInput,
  SaveHotSourcePreferencesInput,
  SaveTopicInput,
  SaveProviderInput,
  SaveManualMaterialInput,
  GenerateFrameworksInput,
  SaveFrameworkInput,
  SaveFrameworkTemplateInput,
  GenerateArticlesInput,
  ReviseArticleInput,
  ReviseSelectionInput,
  GenerateTitlesDigestInput,
  SaveArticleInput,
  RestoreArticleVersionInput,
  RenameArticleVersionInput,
  SaveReviewRoleInput, StartReviewInput, UpdateReviewProblemInput, AddManualReviewProblemInput,
  StreamEvent,
  GenerationEvent,
  UpdateHotFavoriteTagsInput
} from '../shared/contracts.js'

const api: MoliuApi = {
  app: {
    readDiagnostics: operation => ipcRenderer.invoke('diagnostics:read', operation),
    exportDiagnostics: operation => ipcRenderer.invoke('diagnostics:export', operation),
    reportRendererError: () => ipcRenderer.invoke('diagnostics:renderer-error'),
    bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
    getDataPath: () => ipcRenderer.invoke('app:data-path'),
    openExternal: (url: string) => ipcRenderer.invoke('app:open-external', url),
    exportArticle: (input: { articleId: string; format: 'markdown' | 'html'; targetDir?: string }) =>
      ipcRenderer.invoke('app:export-article', input),
    exportLayout: (input: { layoutId: string; targetDir?: string }) => ipcRenderer.invoke('app:export-layout', input),
    exportLayoutImage: input => ipcRenderer.invoke('app:export-layout-image', input),
    exportLayoutPreset: (input) => ipcRenderer.invoke('app:export-layout-preset', input),
    importLayoutPreset: () => ipcRenderer.invoke('app:import-layout-preset'),
    createBackup: (input?: { targetDir?: string }) => ipcRenderer.invoke('app:backup-create', input),
    restoreBackup: (input: { bundleDir: string; confirmed?: boolean }) => ipcRenderer.invoke('app:backup-restore', input),
    listBackups: () => ipcRenderer.invoke('app:backup-list'),
    inspectBackup: (input: { bundleDir: string }) => ipcRenderer.invoke('app:backup-inspect', input),
    exportPortableBackup: () => ipcRenderer.invoke('app:backup-export-portable'),
    selectPortableBackup: () => ipcRenderer.invoke('app:backup-select-portable'),
    getUsageLedger: (days?: number) => ipcRenderer.invoke('app:usage-ledger', days),
    reloadApp: () => ipcRenderer.invoke('app:reload')
  },
  imports: {
    listPending: stage => ipcRenderer.invoke('imports:pending:list', stage),
    completePending: input => ipcRenderer.invoke('imports:pending:complete', input),
    getPending: (stage) => ipcRenderer.invoke('imports:pending:get', stage),
    savePending: (stage, draft) => ipcRenderer.invoke('imports:pending:save', { stage, draft }),
    pickFile: (input) => ipcRenderer.invoke('imports:pick', input),
    preview: (input) => ipcRenderer.invoke('imports:preview', input),
    commit: (input) => ipcRenderer.invoke('imports:commit', input),
    downloadTemplate: (input) => ipcRenderer.invoke('imports:download-template', input),
    export: (input) => ipcRenderer.invoke('imports:export', input)
  },
  clipboard: {
    writeRichText: (html: string, text: string) => ipcRenderer.invoke('clipboard:writeRichText', { html, text }),
    prepareLayout: (layoutId, mode) => ipcRenderer.invoke('clipboard:prepare-layout', { layoutId, mode })
  },
  generation: {
    cancel: (domain: string) => ipcRenderer.invoke('generation:cancel', domain),
    active: () => ipcRenderer.invoke('generation:active'),
    list: (limit?: number) => ipcRenderer.invoke('generation:list', limit),
    retryCandidate: (input) => ipcRenderer.invoke('generation:retry-candidate', input),
    events: (callback: (event: GenerationEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: GenerationEvent): void => callback(data)
      ipcRenderer.on('generation:events', listener)
      return () => ipcRenderer.removeListener('generation:events', listener)
    }
  },
  settings: {
    getTextPricing: () => ipcRenderer.invoke('settings:text-pricing:get'),
    saveTextPricing: (input) => ipcRenderer.invoke('settings:text-pricing:save', input),
    saveModelRoute: (input) => ipcRenderer.invoke('settings:model-route:save', input)
  },
  providers: {
    presets: () => ipcRenderer.invoke('providers:presets'),
    list: () => ipcRenderer.invoke('providers:list'),
    save: (input: SaveProviderInput) => ipcRenderer.invoke('providers:save', input),
    testAndSave: (input: SaveProviderInput) => ipcRenderer.invoke('providers:test-and-save', input),
    remove: (id: string) => ipcRenderer.invoke('providers:remove', id),
    test: (id: string) => ipcRenderer.invoke('providers:test', id),
    testDraft: (input: ProviderDraftTestInput) => ipcRenderer.invoke('providers:test-draft', input),
    logs: (providerId?: string) => ipcRenderer.invoke('providers:logs', providerId)
  },
  dreamina: {
    status: () => ipcRenderer.invoke('dreamina:status'),
    login: () => ipcRenderer.invoke('dreamina:login')
  },
  writingSkills: {
    list: () => ipcRenderer.invoke('writing-skills:list'),
    add: input => ipcRenderer.invoke('writing-skills:add', input),
    remove: id => ipcRenderer.invoke('writing-skills:remove', id)
  },
  prompts: {
    list: () => ipcRenderer.invoke('prompts:list'),
    listVersions: (key: string) => ipcRenderer.invoke('prompts:list-versions', key),
    update: (input: { key: string; content: string; note?: string }) =>
      ipcRenderer.invoke('prompts:update', input),
    restore: (input: { key: string; version: number }) =>
      ipcRenderer.invoke('prompts:restore', input),
    reset: (key: string) => ipcRenderer.invoke('prompts:reset', key)
  },
  accounts: {
    list: () => ipcRenderer.invoke('accounts:list'),
    get: (id: string) => ipcRenderer.invoke('accounts:get', id),
    generate: (input: GenerateAccountInput) => ipcRenderer.invoke('accounts:generate', input),
    save: (input: SaveAccountInput) => ipcRenderer.invoke('accounts:save', input),
    setCurrent: (id: string) => ipcRenderer.invoke('accounts:set-current', id),
    setLocked: (id: string, locked: boolean) =>
      ipcRenderer.invoke('accounts:set-locked', id, locked),
    restore: (input: RestoreVersionInput) => ipcRenderer.invoke('accounts:restore', input),
    remove: (id: string) => ipcRenderer.invoke('accounts:remove', id),
    listRedlines: (profileId: string) => ipcRenderer.invoke('accounts:redlines:list', profileId),
    addRedline: (input: AddAccountRedlineInput) => ipcRenderer.invoke('accounts:redlines:add', input),
    removeRedline: (id: string) => ipcRenderer.invoke('accounts:redlines:remove', id),
    listPlatformAccounts: (profileId: string) => ipcRenderer.invoke('accounts:platforms:list', profileId),
    addPlatformAccount: (input: AddAccountPlatformInput) => ipcRenderer.invoke('accounts:platforms:add', input),
    removePlatformAccount: (id: string) => ipcRenderer.invoke('accounts:platforms:remove', id),
    listMemories: (profileId: string) => ipcRenderer.invoke('accounts:memories:list', profileId),
    addMemory: (input: AddAccountMemoryInput) => ipcRenderer.invoke('accounts:memories:add', input),
    removeMemory: (id: string) => ipcRenderer.invoke('accounts:memories:remove', id),
    listStyleSamples: (profileId: string) => ipcRenderer.invoke('accounts:samples:list', profileId),
    saveStyleSample: (input: SaveAccountStyleSampleInput) => ipcRenderer.invoke('accounts:samples:save', input),
    removeStyleSample: (id: string) => ipcRenderer.invoke('accounts:samples:remove', id)
  },
  hotspots: {
    bootstrap: () => ipcRenderer.invoke('hotspots:bootstrap'),
    saveSourcePreferences: (input: SaveHotSourcePreferencesInput) =>
      ipcRenderer.invoke('hotspots:preferences:save', input),
    refresh: (sourceIds?: string[]) => ipcRenderer.invoke('hotspots:refresh', sourceIds),
    listFavorites: (includeArchived?: boolean) => ipcRenderer.invoke('hotspots:favorites:list', includeArchived),
    addFavorite: (input: AddHotFavoriteInput) =>
      ipcRenderer.invoke('hotspots:favorites:add', input),
    updateFavoriteTags: (input: UpdateHotFavoriteTagsInput) =>
      ipcRenderer.invoke('hotspots:favorites:update-tags', input),
    removeFavorite: (id: string) => ipcRenderer.invoke('hotspots:favorites:remove', id),
    setFavoriteStatus: (id: string, status: 'active' | 'archived') => ipcRenderer.invoke('hotspots:favorites:set-status', { id, status }),
    listLabels: () => ipcRenderer.invoke('hotspots:labels:list'),
    saveLabel: (input: { id?: string; name: string }) => ipcRenderer.invoke('hotspots:labels:save', input),
    removeLabel: (id: string) => ipcRenderer.invoke('hotspots:labels:remove', id),
    filter: (input: FilterHotspotsInput) => ipcRenderer.invoke('hotspots:filter', input),
    getWeiboStatus: () => ipcRenderer.invoke('hotspots:weibo:status'),
    saveWeiboCookie: (cookie: string) => ipcRenderer.invoke('hotspots:weibo:save', cookie),
    weiboLogin: () => ipcRenderer.invoke('hotspots:weibo:login'),
    clearWeiboCookie: () => ipcRenderer.invoke('hotspots:weibo:clear'),
    onStream: (callback: (event: StreamEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: StreamEvent): void => callback(data)
      ipcRenderer.on('hotspots:stream', listener)
      return () => ipcRenderer.removeListener('hotspots:stream', listener)
    }
  },
  topics: {
    getSchema: () => ipcRenderer.invoke('topics:schema:get'),
    saveSchema: (fields) => ipcRenderer.invoke('topics:schema:save', fields),
    resetSchema: () => ipcRenderer.invoke('topics:schema:reset'),
    list: (libraryOnly?: boolean) => ipcRenderer.invoke('topics:list', libraryOnly),
    generate: (input: GenerateTopicsInput) => ipcRenderer.invoke('topics:generate', input),
    retryOne: (input: RetryTopicInput) => ipcRenderer.invoke('topics:retry-one', input),
    save: (input: SaveTopicInput) => ipcRenderer.invoke('topics:save', input),
    setLocked: (id: string, locked: boolean) => ipcRenderer.invoke('topics:set-locked', id, locked),
    setInLibrary: (id: string, inLibrary: boolean) =>
      ipcRenderer.invoke('topics:set-in-library', id, inLibrary),
    remove: (id: string) => ipcRenderer.invoke('topics:remove', id),
    onStream: (callback: (event: StreamEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: StreamEvent): void => callback(data)
      ipcRenderer.on('topics:stream', listener)
      return () => ipcRenderer.removeListener('topics:stream', listener)
    }
  },
  materials: {
    document: (id) => ipcRenderer.invoke('materials:document', id),
    previewContext: (input) => ipcRenderer.invoke('materials:preview-context', input),
    list: () => ipcRenderer.invoke('materials:list'),
    search: (input: MaterialSearchInput) => ipcRenderer.invoke('materials:search', input),
    addSearchResult: (input: AddSearchMaterialInput) =>
      ipcRenderer.invoke('materials:add-search-result', input),
    addManual: (input: SaveManualMaterialInput) => ipcRenderer.invoke('materials:add-manual', input),
    updateManual: (id, input) => ipcRenderer.invoke('materials:update-manual', id, input),
    addFile: (input: AddFileMaterialInput) => ipcRenderer.invoke('materials:add-file', input),
    addUrl: (input: { url: string; relatedTopicId?: string }) => ipcRenderer.invoke('materials:add-url', input),
    remove: (id: string) => ipcRenderer.invoke('materials:remove', id),
    usage: () => ipcRenderer.invoke('materials:usage')
  },
  frameworks: {
    listTemplates: () => ipcRenderer.invoke('frameworks:templates:list'),
    saveTemplate: (input: SaveFrameworkTemplateInput) => ipcRenderer.invoke('frameworks:templates:save', input),
    list: () => ipcRenderer.invoke('frameworks:list'),
    generate: (input: GenerateFrameworksInput) => ipcRenderer.invoke('frameworks:generate', input),
    retryOne: (input: RetryFrameworkInput) => ipcRenderer.invoke('frameworks:retry-one', input),
    versions: (id: string) => ipcRenderer.invoke('frameworks:versions', id),
    resetTemplate: (id: string) => ipcRenderer.invoke('frameworks:templates:reset', id),
    save: (input: SaveFrameworkInput) => ipcRenderer.invoke('frameworks:save', input),
    setLocked: (id: string, locked: boolean) => ipcRenderer.invoke('frameworks:set-locked', id, locked),
    remove: (id: string) => ipcRenderer.invoke('frameworks:remove', id),
    onStream: (callback: (event: StreamEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: StreamEvent): void => callback(data)
      ipcRenderer.on('frameworks:stream', listener)
      return () => ipcRenderer.removeListener('frameworks:stream', listener)
    }
  },
  articles: {
    getSummary: (id) => ipcRenderer.invoke('articles:summary', id),
    list: () => ipcRenderer.invoke('articles:list'),
    listSummaries: (query) => ipcRenderer.invoke('articles:summaries', query),
    factContext: (id) => ipcRenderer.invoke('articles:fact-context', id),
    confirmFact: (input) => ipcRenderer.invoke('articles:fact-confirm', input),
    get: (id: string) => ipcRenderer.invoke('articles:get', id),
    getDraft: (id) => ipcRenderer.invoke('articles:draft:get', id),
    saveDraft: (input) => ipcRenderer.invoke('articles:draft:save', input),
    discardDraft: (id) => ipcRenderer.invoke('articles:draft:discard', id),
    commitDraft: (id, revision) => ipcRenderer.invoke('articles:draft:commit', id, revision),
    generate: (input: GenerateArticlesInput) => ipcRenderer.invoke('articles:generate', input),
    revise: (input: ReviseArticleInput) => ipcRenderer.invoke('articles:revise', input),
    reviseSelection: (input: ReviseSelectionInput) => ipcRenderer.invoke('articles:revise-selection', input),
    generateTitles: (input: GenerateTitlesDigestInput) => ipcRenderer.invoke('articles:generate-titles', input),
    applyPublishTitle: input => ipcRenderer.invoke('articles:apply-publish-title', input),
    listRequests: () => ipcRenderer.invoke('articles:requests'),
    retryRequest: (id) => ipcRenderer.invoke('articles:retry-request', id),
    continueResult: (id, index) => ipcRenderer.invoke('articles:continue-result', { id, index }),
    recoverResult: (id, index, markdown) => ipcRenderer.invoke('articles:recover-result', { id, index, markdown }),
    adoptCandidate: (input) => ipcRenderer.invoke('articles:adopt-candidate', input),
    save: (input: SaveArticleInput) => ipcRenderer.invoke('articles:save', input),
    restore: (input: RestoreArticleVersionInput) => ipcRenderer.invoke('articles:restore', input),
    renameVersion: (input: RenameArticleVersionInput) => ipcRenderer.invoke('articles:rename-version', input),
    setLocked: (id: string, locked: boolean) => ipcRenderer.invoke('articles:set-locked', id, locked),
    remove: (id: string) => ipcRenderer.invoke('articles:remove', id),
    onStream: (callback: (event: StreamEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: StreamEvent): void => callback(data)
      ipcRenderer.on('articles:stream', listener)
      return () => ipcRenderer.removeListener('articles:stream', listener)
    }
  },
  reviews: {
    listRoles: () => ipcRenderer.invoke('reviews:roles:list'),
    saveRole: (input: SaveReviewRoleInput) => ipcRenderer.invoke('reviews:roles:save', input),
    removeRole: (id: string) => ipcRenderer.invoke('reviews:roles:remove', id),
    exportRoles: () => ipcRenderer.invoke('reviews:roles:export'),
    importRoles: () => ipcRenderer.invoke('reviews:roles:import'),
    listTasks: (articleId?: string) => ipcRenderer.invoke('reviews:tasks:list', articleId),
    createManualTask: (articleId: string) => ipcRenderer.invoke('reviews:manual-task', articleId),
    start: (input: StartReviewInput) => ipcRenderer.invoke('reviews:start', input),
    updateProblem: (input: UpdateReviewProblemInput) => ipcRenderer.invoke('reviews:problems:update', input),
    setProblemsAdopted: (taskId: string, adopted: boolean) => ipcRenderer.invoke('reviews:problems:set-adopted', { taskId, adopted }),
    addManualProblem: (input: AddManualReviewProblemInput) => ipcRenderer.invoke('reviews:problems:add', input),
    apply: (taskId, providerId, model, selectedProblemIds) => ipcRenderer.invoke('reviews:apply', taskId, providerId, model, selectedProblemIds),
    onStream: (callback: (event: StreamEvent) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, data: StreamEvent): void => callback(data)
      ipcRenderer.on('reviews:stream', listener)
      return () => ipcRenderer.removeListener('reviews:stream', listener)
    }
  },
  visuals: {
    studio: {
      listIndependent: () => ipcRenderer.invoke('visual-studio:independent:list'),
      startIndependent: input => ipcRenderer.invoke('visual-studio:independent:start', input),
      recheckIndependent: id => ipcRenderer.invoke('visual-studio:independent:recheck', id),
      confirmIndependentNotSubmitted: id => ipcRenderer.invoke('visual-studio:independent:confirm-not-submitted', id),
      downloadIndependent: id => ipcRenderer.invoke('visual-studio:independent:download', id),
      reuseIndependent: input => ipcRenderer.invoke('visual-studio:independent:reuse', input),
      styles: () => ipcRenderer.invoke('visual-studio:styles'),
      saveStyle: input => ipcRenderer.invoke('visual-studio:save-style', input),
      archiveStyle: (id, archived) => ipcRenderer.invoke('visual-studio:archive-style', { id, archived }),
      styleHistory: id => ipcRenderer.invoke('visual-studio:style-history', id),
      importReference: data => ipcRenderer.invoke('visual-studio:import-reference', data),
      referenceFromAsset: id => ipcRenderer.invoke('visual-studio:reference-from-asset', id),
      samples: () => ipcRenderer.invoke('visual-studio:samples'),
      recheckSamples: () => ipcRenderer.invoke('visual-studio:recheck-samples'),
      sampleStyle: input => ipcRenderer.invoke('visual-studio:sample-style', input),
      analyzeReference: input => ipcRenderer.invoke('visual-studio:analyze-reference', input),
      defaultStyle: id => ipcRenderer.invoke('visual-studio:default-style', id),
      bindStyle: (accountId, styleId) => ipcRenderer.invoke('visual-studio:bind-style', { accountId, styleId }),
      plans: id => ipcRenderer.invoke('visual-studio:plans', id),
      plan: input => ipcRenderer.invoke('visual-studio:plan', input),
      savePlan: (input,draftRevision) => ipcRenderer.invoke('visual-studio:save-plan', draftRevision === undefined ? input : {plan:input,draftRevision}),
      getDraft: id => ipcRenderer.invoke('visual-studio:draft:get', id),
      saveDraft: input => ipcRenderer.invoke('visual-studio:draft:save', input),
      discardDraft: (planId,revision) => ipcRenderer.invoke('visual-studio:draft:discard', {planId,revision}),
      assetStates: id => ipcRenderer.invoke('visual-studio:asset-states',id),
      jobs: id => ipcRenderer.invoke('visual-studio:jobs',id),
      enqueue: input => ipcRenderer.invoke('visual-studio:enqueue',input),
      controlJob: input => ipcRenderer.invoke('visual-studio:control-job',input),
      prompts: input => ipcRenderer.invoke('visual-studio:prompts', input),
      generate: input => ipcRenderer.invoke('visual-studio:generate', input),
      select: input => ipcRenderer.invoke('visual-studio:select', input),
      review: input => ipcRenderer.invoke('visual-studio:review', input),
      preview: id => ipcRenderer.invoke('visual-studio:preview', id),
      apply: input => ipcRenderer.invoke('visual-studio:apply', input),
      undo: input => ipcRenderer.invoke('visual-studio:undo', input),
      pruneStale: input => ipcRenderer.invoke('visual-studio:prune-stale', input ?? {})
    },
    createManualPack: (id) => ipcRenderer.invoke('visuals:manual-pack', id),
    list: (articleId?: string) => ipcRenderer.invoke('visuals:list', articleId),
    importImageData: (input) => ipcRenderer.invoke('visuals:import-image-data', input),
    listAssets: (packId: string) => ipcRenderer.invoke('visuals:list-assets', packId),
  },
  layouts: {
    list: (articleId?: string) => ipcRenderer.invoke('layouts:list', articleId),
    themes: () => ipcRenderer.invoke('layouts:themes'),
    genres: () => ipcRenderer.invoke('layouts:genres'),
    // 实时预览：与正式排版同一套渲染，所见即所得
    renderPreview: (input) =>
      ipcRenderer.invoke('layouts:renderPreview', input),
    previewSample: (input) => ipcRenderer.invoke('layouts:preview-sample', input),
    previewArticle: (input) => ipcRenderer.invoke('layouts:preview-article', input),
    generatePlan: (input: GenerateLayoutPlanInput) => ipcRenderer.invoke('layouts:plan', input),
    listCollections: (articleId) => ipcRenderer.invoke('layouts:collections:list', articleId),
    saveCollection: (input) => ipcRenderer.invoke('layouts:collections:save', input),
    assignCollection: (articleId, collectionId) => ipcRenderer.invoke('layouts:collections:assign', articleId, collectionId),
    getAccountDefault: (accountId, platform) => ipcRenderer.invoke('layouts:account-default:get', accountId, platform),
    listAccountVersions: (accountId, platform) => ipcRenderer.invoke('layouts:account-versions:list', accountId, platform),
    setAccountDefault: (input) => ipcRenderer.invoke('layouts:account-default:set', input),
    getAccountDraft: (accountId, platform) => ipcRenderer.invoke('layouts:account-draft:get', accountId, platform),
    saveAccountDraft: (input) => ipcRenderer.invoke('layouts:account-draft:save', input),
    listAccountTemplates: (accountId) => ipcRenderer.invoke('layouts:account-templates:list', accountId),
    saveAccountTemplate: (input) => ipcRenderer.invoke('layouts:account-templates:save', input),
    removeAccountTemplate: (accountId, id, expectedRevision) => ipcRenderer.invoke('layouts:account-templates:remove', accountId, id, expectedRevision),
    activateAccountDraft: (accountId, platform, revision) => ipcRenderer.invoke('layouts:account-draft:activate', accountId, platform, revision),
    create: (input) => ipcRenderer.invoke('layouts:create', input),
    renderCheck: (layoutId: string) => ipcRenderer.invoke('layouts:render-check', layoutId),
    checkWechatOutput: (layoutId) => ipcRenderer.invoke('layouts:check-wechat-output', layoutId),
    remove: (id: string) => ipcRenderer.invoke('layouts:remove', id)
  },
  publishCards: {
    list: () => ipcRenderer.invoke('publish-cards:list'),
    save: group => ipcRenderer.invoke('publish-cards:save', group),
    previewImport: content => ipcRenderer.invoke('publish-cards:preview-import', content),
    importPackage: () => ipcRenderer.invoke('publish-cards:import-package'),
    exportEditable: group => ipcRenderer.invoke('publish-cards:export-editable', group),
    generate: input => ipcRenderer.invoke('publish-cards:generate', input),
    paginateArticle: (articleId, versionId) => ipcRenderer.invoke('publish-cards:paginate-article', articleId, versionId),
    fromArticleImages: (articleId, versionId) => ipcRenderer.invoke('publish-cards:from-article-images', articleId, versionId),
    deliver: input => ipcRenderer.invoke('publish-cards:deliver', input),
    resolve: input => ipcRenderer.invoke('publish-cards:resolve', input)
  },
  publishing: {
    getWechatChannel: () => ipcRenderer.invoke('publishing:wechat:get'),
    saveWechatChannel: (input) => ipcRenderer.invoke('publishing:wechat:save', input),
    testWechatChannel: (input) => ipcRenderer.invoke('publishing:wechat:test', input),
    getForm: (id) => ipcRenderer.invoke('publishing:form:get', id),
    saveForm: (input) => ipcRenderer.invoke('publishing:form:save', input),
    preflight: (input) => ipcRenderer.invoke('publishing:preflight', input),
    resolveUnknown: (input) => ipcRenderer.invoke('publishing:resolve-unknown', input),
    retry: (id) => ipcRenderer.invoke('publishing:retry', id),
    list: () => ipcRenderer.invoke('publishing:list'),
    pushWechatDraft: (input) => ipcRenderer.invoke('publishing:wechat:push-draft', input),
    publish: (input: { publicationId: string }) => ipcRenderer.invoke('publishing:wechat:publish', input),
    checkPublish: (input: { publicationId: string }) => ipcRenderer.invoke('publishing:wechat:check-publish', input),
    update: (input) => ipcRenderer.invoke('publishing:update', input),
    saveRetro: (input) => ipcRenderer.invoke('publishing:retro', input),
    refreshMetrics: ({ publicationId }) => ipcRenderer.invoke('publishing:refresh-metrics', publicationId),
    uploadWechatCover: (input) => ipcRenderer.invoke('publishing:wechat:upload-cover', input)
  }
}

contextBridge.exposeInMainWorld('moliu', api)
