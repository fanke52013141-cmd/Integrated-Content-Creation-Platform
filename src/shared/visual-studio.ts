import type { Article, VisualAsset, ImageQuality, ImageResolution } from './contracts.js'

export interface StyleReference { id: string; fileName: string; url: string }
/** 用户自定义的风格字段：名称 + 内容，会按顺序追加进风格描述 */
export interface VisualStyleExtraField { id: string; name: string; value: string }

export interface VisualStyleInput {
  id?: string; expectedVersionId?: string; name: string; description: string
  colors: string; medium: string; composition: string; avoid: string
  references: StyleReference[]
  extra?: VisualStyleExtraField[]
}
export interface VisualStyle extends VisualStyleInput {
  id: string; versionId: string; version: number; archived: boolean; createdAt: string
}
export interface PictureAnchor { versionId?: string; block: string; occurrence: number; placement: 'before' | 'after' | 'top' }
/** F1 配图回看（文本模型比对版）：提示词与其挂载位置的匹配度结论 */
export interface PictureReview {
  verdict: 'match' | 'weak' | 'mismatch'
  reason: string
}
export interface PictureBrief {
  id: string; kind: 'cover' | 'header' | 'inline' | 'release'; slot: number
  subject: string; purpose: string; ratio: string; alt: string; caption: string
  anchor: PictureAnchor; priority: 'required' | 'optional'
  prompt: string; promptLocked: boolean; style?: VisualStyle
  /** Omitted on legacy plans; required or already adopted pictures remain enabled. */
  included?: boolean
  selectedAssetId?: string
  promptStale?: boolean
  approvedAssetSignature?: string
  /** 匹配度回看结论；提示词或内容语义变化后自动失效清空 */
  review?: PictureReview
}
export interface VisualPlan {
  id: string; articleId: string; articleVersionId: string; sourceMarkdown: string
  revision: number; nextSlot: number; title: string; reasoning: string; pictures: PictureBrief[]
  style?: VisualStyle; promptsStale: boolean; createdAt: string
}
export interface PlanVisualsInput {
  articleId: string; providerId: string; model: string
  count: number | 'auto'; density: 'minimal' | 'standard' | 'rich'
  cover: boolean; header: boolean; maxInline: number
}
export interface VisualModelTarget { providerId: string; model: string }
export interface GeneratePictureInput extends VisualModelTarget {
  planId: string; pictureId: string; expectedRevision: number; referenceMode: 'image' | 'text'
  quality?: ImageQuality; resolution?: ImageResolution
  /** 一次生成的候选张数（1~4，默认 1，PRD §4.2「数量」）；队列串行依次产出同图多候选 */
  count?: number
}
export interface VisualPlanDraft { planId: string; revision: number; baseRevision: number; plan: VisualPlan | null; updatedAt: string }
export type EnqueuePictureInput = GeneratePictureInput & { batchId?: string }
export type VisualJobAction = 'pause' | 'resume' | 'retry' | 'check-result' | 'confirm-not-submitted' | 'cancel'
export interface VisualImageJob {
  /** 同一次确认的多图位共享批次标识；旧任务无此字段。 */
  batchId?: string; candidateIndex?: number
  id: string; planId: string; pictureId: string; signature: string; input: GeneratePictureInput
  status: 'queued' | 'running' | 'recovering' | 'completed' | 'failed' | 'paused' | 'unknown' | 'cancelled'
  remoteTaskId?: string; assetId?: string; error?: string
  createdAt: string; updatedAt: string
}
/** 跟踪首次入队和重复点击的区别；兼容既有读取 job.id 的调用方。 */
export type VisualEnqueueResult = VisualImageJob & { addedCount: number }
export function pendingPictureJob(jobs: VisualImageJob[], pictureId: string): VisualImageJob | undefined {
  return jobs.find(job => job.pictureId === pictureId && ['queued', 'running', 'recovering', 'unknown', 'paused'].includes(job.status))
}
export function visualJobSummary(jobs: VisualImageJob[]): string {
  const counts = { completed: 0, failed: 0, cancelled: 0, paused: 0, unknown: 0, queued: 0, running: 0, recovering: 0 }
  for (const job of jobs) counts[job.status]++
  const pending = counts.queued + counts.running + counts.recovering
  return [
    `${counts.completed}/${jobs.length} 已完成`,
    pending && `处理中 ${pending}`,
    counts.failed && `失败 ${counts.failed}`,
    counts.cancelled && `已取消 ${counts.cancelled}`,
    counts.paused && `已暂停 ${counts.paused}`,
    counts.unknown && `待核对 ${counts.unknown}`
  ].filter(Boolean).join(' · ')
}
export interface VisualAssetState { assetId: string; status: 'current' | 'outdated' | 'unverified' }
export interface StyleSampleTask {
  id: string; style: VisualStyleInput; providerId: string; model: string
  status: 'running'|'completed'|'unknown'|'failed'; remoteTaskId?: string
  reference?: StyleReference; error?: string; createdAt: string
}
export interface IndependentImageInput extends VisualModelTarget {
  requestId: string
  prompt: string
  ratio: '21:9' | '16:9' | '4:3' | '3:4' | '1:1'
  styleId?: string
  styleVersionId?: string
  quality?: ImageQuality
  resolution?: ImageResolution
}
export interface IndependentImageJob {
  id: string; input: IndependentImageInput; style?: VisualStyle
  status: 'running' | 'completed' | 'unknown' | 'failed'
  remoteTaskId?: string; image?: StyleReference; error?: string; createdAt: string
}
export type ReuseIndependentImageInput = { id: string; articleId: string } & (
  { kind: 'cover' | 'inline' } | { planId: string; pictureId: string; expectedRevision: number }
)
export interface ApplyVisualPreview {
  markdown: string; baseVersionId: string; conflicts: string[]
  coverAssetId?: string; inserted: number
  hasChanges?: boolean
  suggestions?: Array<{ pictureId: string; previousBlock: string; anchor: PictureAnchor; score: number }>
}
export interface VisualStudioApi {
  listIndependent(): Promise<IndependentImageJob[]>
  startIndependent(input: IndependentImageInput): Promise<IndependentImageJob>
  recheckIndependent(id: string): Promise<IndependentImageJob>
  confirmIndependentNotSubmitted(id: string): Promise<IndependentImageJob>
  downloadIndependent(id: string): Promise<{ canceled: boolean }>
  reuseIndependent(input: ReuseIndependentImageInput): Promise<VisualAsset>
  styles(): Promise<VisualStyle[]>
  saveStyle(input: VisualStyleInput): Promise<VisualStyle>
  archiveStyle(id: string, archived: boolean): Promise<void>
  styleHistory(id: string): Promise<VisualStyle[]>
  importReference(data: ArrayBuffer): Promise<StyleReference>
  referenceFromAsset(assetId: string): Promise<StyleReference>
  analyzeReference(input: VisualModelTarget & { referenceId: string }): Promise<string>
  sampleStyle(input: VisualModelTarget & { style: VisualStyleInput }): Promise<StyleReference>
  samples(): Promise<StyleSampleTask[]>
  recheckSamples(): Promise<void>
  defaultStyle(accountId: string): Promise<VisualStyle | null>
  bindStyle(accountId: string, styleId: string | null): Promise<void>
  plans(articleId: string): Promise<VisualPlan[]>
  plan(input: PlanVisualsInput): Promise<VisualPlan>
  savePlan(input: VisualPlan, draftRevision?: number): Promise<VisualPlan>
  getDraft(planId: string): Promise<VisualPlanDraft | null>
  saveDraft(input: { plan: VisualPlan; expectedRevision: number }): Promise<VisualPlanDraft>
  discardDraft(planId: string, revision: number): Promise<void>
  assetStates(planId: string): Promise<VisualAssetState[]>
  jobs(planId: string): Promise<VisualImageJob[]>
  enqueue(input: EnqueuePictureInput): Promise<VisualEnqueueResult>
  controlJob(input: { id: string; action: VisualJobAction }): Promise<void>
  prompts(input: VisualModelTarget & { planId: string; expectedRevision: number; /** 最终提示词翻译为英文（默认关，PRD 开放问题2） */ translateToEnglish?: boolean }): Promise<VisualPlan>
  review(input: VisualModelTarget & { planId: string; expectedRevision: number }): Promise<VisualPlan>
  generate(input: GeneratePictureInput): Promise<VisualAsset>
  select(input: { planId: string; pictureId: string; assetId: string; expectedRevision: number; allowOutdated?: boolean }): Promise<VisualPlan>
  /** 清理超期（默认 30 天）未被选用且未被引用的候选图；返回清理数量 */
  pruneStale(input?: { days?: number }): Promise<{ removed: number }>
  preview(planId: string): Promise<ApplyVisualPreview>
  apply(input: { planId: string; expectedRevision: number; baseVersionId: string }): Promise<Article>
  undo(input: { planId: string; expectedVersionId: string }): Promise<Article>
}

export function pictureIncluded(picture: PictureBrief): boolean {
  return picture.included ?? (picture.priority === 'required' || Boolean(picture.selectedAssetId))
}

/** Stable generation content; excludes placement/captions/adoption so those changes never waste images. */
export function pictureSignature(plan: VisualPlan, picture: PictureBrief): string {
  const style = picture.style ?? plan.style
  return JSON.stringify({ subject: picture.subject, purpose: picture.purpose, ratio: picture.ratio, prompt: picture.prompt,
    style: style?.versionId ?? null, refs: style?.references.map(ref => ref.id) ?? [] })
}

export function blockSimilarity(left: string, right: string): number {
  const grams=(text: string)=>{
    const normalized=text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'')
    return new Set(normalized.length<2?[normalized]:Array.from({length:normalized.length-1},(_,i)=>normalized.slice(i,i+2)))
  }
  const a=grams(left),b=grams(right)
  if(!left.trim()||!right.trim())return 0
  return 2*[...a].filter(item=>b.has(item)).length/(a.size+b.size)
}

/** Paragraph snapshots disambiguate identical text without depending on changing line numbers. */
export function articleBlocks(markdown: string): Array<{ text: string; start: number; end: number; occurrence: number }> {
  const result: Array<{ text: string; start: number; end: number; occurrence: number }> = []
  const seen = new Map<string, number>()
  let start: number | null = null, end = 0, fence = ''
  const flush = () => {
    if (start === null) return
    const text = markdown.slice(start,end).trimEnd()
    const occurrence = seen.get(text) ?? 0
    seen.set(text, occurrence + 1)
    result.push({ text, start, end: start + text.length, occurrence })
    start = null
  }
  for (const line of markdown.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!line[0]) continue
    if (!line[0].trim() && !fence) { flush(); continue }
    if (start === null) start = line.index
    end = line.index + line[0].length
    const marker = line[0].match(/^ {0,3}(`{3,}|~{3,})/)
    if (marker) {
      if (!fence) fence = marker[1]
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = ''
    }
  }
  flush()
  return result
}

export function styleDescription(style?: VisualStyle): string {
  if (!style) return '清晰、简洁、与文章主题一致'
  const extras = (style.extra ?? []).filter((field) => field.name.trim() && field.value.trim())
    .map((field) => `${field.name.trim()}：${field.value.trim()}`)
  return `${style.name}。${style.description}。表现方式：${style.medium}。色彩：${style.colors}。构图：${style.composition}。避免：${style.avoid}${extras.length ? `。${extras.join('。')}` : ''}`
}
