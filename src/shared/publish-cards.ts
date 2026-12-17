export type CardPlatform = 'xiaohongshu' | 'wechat-newspic'
export type PublishView = 'wechat' | CardPlatform
export const PUBLISH_VIEWS: ReadonlyArray<{ id: PublishView; label: string }> = [
  { id: 'wechat', label: '公众号长文' },
  { id: 'wechat-newspic', label: '小绿书' },
  { id: 'xiaohongshu', label: '小红书' }
]

export function resolvePublishView(value: string | null): PublishView {
  return PUBLISH_VIEWS.find(view => view.id === value)?.id ?? 'wechat'
}
export type CardPageType = 'cover' | 'point' | 'steps' | 'screenshot' | 'image'
export const CARD_SOURCE_AI_MAX_LENGTH = 20_000
export const CARD_IMPORT_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const CARD_IMPORT_TOTAL_MAX_BYTES = 32_000_000
export type CardArticleMode = 'original' | 'summary' | 'images'
export type CardAngle = 'update' | 'tutorial' | 'comparison' | 'custom'

export interface CardPage {
  id: string
  type: CardPageType
  title: string
  text: string
  image?: string
}

export interface CardPublishForm {
  title: string
  body: string
  topics: string
  digest: string
  pageIds?: string[]
}

export interface CardDelivery {
  id: string
  platform: CardPlatform
  status: 'exported' | 'pushed' | 'unknown' | 'failed' | 'published'
  createdAt: string
  title: string
  form: CardPublishForm
  pageIds: string[]
  groupUpdatedAt: string
  images?: string[]
  reference?: string
  url?: string
  appId?: string
  pages?: CardPage[]
  error?: string
}

export interface CardGroup {
  id: string
  title: string
  source?: { articleId: string; versionId: string }
  pages: CardPage[]
  forms: Record<CardPlatform, CardPublishForm>
  deliveries: CardDelivery[]
  updatedAt: string
}

export interface CardGenerationInput {
  articleId: string
  versionId: string
  providerId: string
  model: string
  angle: CardAngle
  customAngle?: string
}

export interface CardDeliveryInput {
  id: string
  updatedAt: string
  platform: CardPlatform
  action: 'export' | 'push'
  appId?: string
}

export interface CardDeliveryResolution {
  id: string
  deliveryId: string
  status: 'pushed' | 'failed' | 'published'
  referenceOrUrl?: string
}

export interface PublishCardsApi {
  list(): Promise<CardGroup[]>
  save(group: CardGroup): Promise<CardGroup>
  previewImport(content: string): Promise<CardGroup>
  importPackage(): Promise<CardGroup | null>
  exportEditable(group: CardGroup): Promise<string | null>
  generate(input: CardGenerationInput): Promise<CardGroup>
  paginateArticle(articleId: string, versionId: string): Promise<CardGroup>
  fromArticleImages(articleId: string, versionId: string): Promise<CardGroup>
  deliver(input: CardDeliveryInput): Promise<CardGroup | null>
  resolve(input: CardDeliveryResolution): Promise<CardGroup>
}

export function createCardGroup(): CardGroup {
  const form = { title: '', body: '', topics: '', digest: '' }
  return {
    id: crypto.randomUUID(),
    title: '',
    pages: [],
    forms: { xiaohongshu: { ...form }, 'wechat-newspic': { ...form } },
    deliveries: [],
    updatedAt: ''
  }
}

export function orderedCardPages(group: CardGroup, platform: CardPlatform): CardPage[] {
  const order = group.forms[platform].pageIds
  if (!order) return group.pages
  const pages = new Map(group.pages.map(page => [page.id, page]))
  return order.flatMap(id => {
    const page = pages.get(id)
    return page ? [page] : []
  })
}

export function validPublishedUrl(platform: CardPlatform, value: string): boolean {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || value.length > 2000) return false
    return platform === 'xiaohongshu'
      ? url.hostname === 'xiaohongshu.com' || url.hostname.endsWith('.xiaohongshu.com')
      : url.hostname === 'mp.weixin.qq.com' || url.hostname.endsWith('.weixin.qq.com')
  } catch {
    return false
  }
}
