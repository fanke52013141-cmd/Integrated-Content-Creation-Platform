import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  CardDelivery,
  CardPage,
  CardPublishForm,
  CardGroup,
  CardPlatform
} from '../../shared/publish-cards.js'

const STORE_FILE = 'publish-card-groups.json'
const MAX_GROUPS = 500
const MAX_PAGES = 20
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_IMAGE_DATA_URL_LENGTH = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 256
const MAX_GROUP_IMAGE_DATA_URL_LENGTH = 48 * 1024 * 1024
const MAX_TEXT_LENGTH = 4_000

type CardDeliveryStatus = CardDelivery['status']
type StoredPayload = { schemaVersion: 1; groups: CardGroup[] }
export interface PublishCardPersistence {
  load(): string | null | Promise<string | null>
  save(content: string): void | Promise<void>
}

function now(): string {
  return new Date().toISOString()
}

function laterThan(previous: string): string {
  const next = Date.now()
  const prior = Date.parse(previous)
  return new Date(Number.isFinite(prior) && next <= prior ? prior + 1 : next).toISOString()
}

function cleanText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value)
}

function validImage(image: unknown): string | undefined {
  if (image === undefined || image === null || image === '') return undefined
  if (typeof image !== 'string' || image.length > MAX_IMAGE_DATA_URL_LENGTH) return undefined
  const match = /^data:image\/(png|jpeg);base64,([a-zA-Z0-9+/=]+)$/.exec(image)
  if (!match || Buffer.byteLength(match[2], 'base64') > MAX_IMAGE_BYTES) return undefined
  return image
}

function requirePlatform(value: unknown): CardPlatform {
  if (value === 'xiaohongshu' || value === 'wechat-newspic') return value
  throw new Error('卡片发布平台无效')
}

function requireDeliveryStatus(value: unknown): CardDeliveryStatus {
  if (value === 'exported' || value === 'pushed' || value === 'unknown' || value === 'failed' || value === 'published') return value
  throw new Error('卡片交付状态无效')
}

function toPage(raw: unknown, { freshId = false }: { freshId?: boolean } = {}): CardPage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('卡片页格式无效')
  const record = raw as Record<string, unknown>
  const type = record.type
  if (type !== 'cover' && type !== 'point' && type !== 'steps' && type !== 'screenshot' && type !== 'image') throw new Error('卡片页类型无效')
  const title = cleanText(record.title, 160)
  const text = cleanText(record.text, MAX_TEXT_LENGTH)
  const image = validImage(record.image)
  if (record.image && !image) throw new Error('卡片图片仅支持不超过 10MB 的 PNG 或 JPG data URL')
  return { id: freshId || !validId(record.id) ? randomUUID() : record.id, type, title, text, ...(image ? { image } : {}) }
}

function toForm(raw: unknown, pageIds: Set<string>): CardPublishForm {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const requestedPageIds = Array.isArray(record.pageIds)
    ? record.pageIds.filter(validId).filter((id, index, values) => values.indexOf(id) === index && pageIds.has(id))
    : []
  return {
    title: cleanText(record.title, 64),
    body: cleanText(record.body, MAX_TEXT_LENGTH),
    topics: cleanText(record.topics, 500),
    digest: cleanText(record.digest, 120),
    ...(Array.isArray(record.pageIds) ? { pageIds: requestedPageIds } : {})
  }
}

function toDelivery(raw: unknown, pageIds: Set<string>): CardDelivery {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('卡片交付记录格式无效')
  const record = raw as Record<string, unknown>
  const snapshotPages = Array.isArray(record.pages) ? record.pages.map(page => toPage(page)) : []
  const deliveredIds = snapshotPages.length ? new Set(snapshotPages.map(page => page.id)) : pageIds
  const pages = Array.isArray(record.pageIds) ? record.pageIds.filter(validId).filter((id, index, values) => values.indexOf(id) === index && deliveredIds.has(id)) : []
  if (!pages.length) throw new Error('卡片交付记录没有有效图片页')
  const images = Array.isArray(record.images) ? record.images.filter((image): image is string => typeof image === 'string' && /^\d+\.(png|jpe?g)$/i.test(image)) : []
  if (snapshotPages.length && (snapshotPages.length !== pages.length || snapshotPages.some((page, index) => page.id !== pages[index]))) {
    throw new Error('卡片交付快照与交付页序不一致')
  }
  const error = cleanText(record.error, 1_000)
  return {
    id: validId(record.id) ? record.id : randomUUID(),
    platform: requirePlatform(record.platform),
    status: requireDeliveryStatus(record.status),
    createdAt: typeof record.createdAt === 'string' && !Number.isNaN(Date.parse(record.createdAt)) ? record.createdAt : now(),
    title: cleanText(record.title, 64),
    form: toForm(record.form, deliveredIds),
    pageIds: pages,
    groupUpdatedAt: typeof record.groupUpdatedAt === 'string' ? record.groupUpdatedAt : now(),
    ...(images.length ? { images } : {}),
    ...(cleanText(record.reference, 300) ? { reference: cleanText(record.reference, 300) } : {}),
    ...(cleanText(record.url, 2_000) ? { url: cleanText(record.url, 2_000) } : {}),
    ...(cleanText(record.appId, 100) ? { appId: cleanText(record.appId, 100) } : {}),
    ...(snapshotPages.length ? { pages: snapshotPages } : {}),
    ...(error ? { error } : {})
  }
}

export function parseCardGroup(raw: unknown, { freshIds = false, discardDeliveries = false }: { freshIds?: boolean; discardDeliveries?: boolean } = {}): CardGroup {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('卡片组格式无效')
  const record = raw as Record<string, unknown>
  const rawPages = Array.isArray(record.pages) ? record.pages : []
  const originalIds = rawPages.map(page => page && typeof page === 'object' && validId((page as Record<string, unknown>).id) ? (page as Record<string, string>).id : undefined)
  const pages = rawPages.map(page => toPage(page, { freshId: freshIds }))
  if (pages.length > MAX_PAGES) throw new Error(`卡片组最多可包含 ${MAX_PAGES} 张卡片`)
  if (pages.reduce((total, page) => total + (page.image?.length ?? 0), 0) > MAX_GROUP_IMAGE_DATA_URL_LENGTH) {
    throw new Error('卡片组图片数据过大，请减少图片或分成多个卡片组')
  }
  const pageIds = new Set(pages.map(page => page.id))
  if (pageIds.size !== pages.length) throw new Error('卡片页标识重复')
  const formsRecord = record.forms && typeof record.forms === 'object' && !Array.isArray(record.forms) ? record.forms as Record<string, unknown> : {}
  const remapForm = (rawForm: unknown): unknown => {
    if (!freshIds || !rawForm || typeof rawForm !== 'object' || Array.isArray(rawForm)) return rawForm
    const form = rawForm as Record<string, unknown>
    const order = Array.isArray(form.pageIds) ? form.pageIds : []
    const remapped = order.flatMap((oldId) => {
      const index = originalIds.indexOf(typeof oldId === 'string' ? oldId : '')
      return index >= 0 ? [pages[index].id] : []
    })
    return { ...form, ...(Array.isArray(form.pageIds) ? { pageIds: remapped } : {}) }
  }
  const deliveries = discardDeliveries ? [] : (Array.isArray(record.deliveries) ? record.deliveries.map(delivery => toDelivery(delivery, pageIds)) : [])
  return {
    id: freshIds || !validId(record.id) ? randomUUID() : record.id,
    title: cleanText(record.title, 160) || '未命名图文卡片',
    ...(!freshIds && record.source && typeof record.source === 'object' && !Array.isArray(record.source) && validId((record.source as Record<string, unknown>).articleId) && validId((record.source as Record<string, unknown>).versionId)
      ? { source: { articleId: (record.source as Record<string, string>).articleId, versionId: (record.source as Record<string, string>).versionId } }
      : {}),
    pages,
    forms: {
      xiaohongshu: toForm(remapForm(formsRecord.xiaohongshu), pageIds),
      'wechat-newspic': toForm(remapForm(formsRecord['wechat-newspic']), pageIds)
    },
    deliveries,
    updatedAt: freshIds ? '' : typeof record.updatedAt === 'string' && !Number.isNaN(Date.parse(record.updatedAt)) ? record.updatedAt : now()
  }
}

/**
 * Card groups intentionally live outside the article tables. A direct import does
 * not need a source article, while its delivery history still remains local and
 * survives application restarts.
 */
export class PublishCardStore {
  private operation = Promise.resolve()

  constructor(private readonly dir: string, private readonly persistence?: PublishCardPersistence) {}

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operation
    let release: (() => void) | undefined
    this.operation = new Promise<void>(resolve => { release = resolve })
    await previous
    try {
      return await operation()
    } finally {
      release?.()
    }
  }

  private file(): string {
    return join(this.dir, STORE_FILE)
  }

  private async load(): Promise<CardGroup[]> {
    try {
      const persisted = this.persistence ? await this.persistence.load() : await readFile(this.file(), 'utf8')
      if (persisted === null) return []
      const raw = JSON.parse(persisted) as unknown
      const payload = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Partial<StoredPayload> : undefined
      if (!payload || payload.schemaVersion !== 1 || !Array.isArray(payload.groups)) throw new Error('卡片组数据格式不受支持')
      return payload.groups.map(group => parseCardGroup(group))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  private async write(groups: CardGroup[]): Promise<void> {
    const content = JSON.stringify({ schemaVersion: 1, groups }, null, 2) + '\n'
    if (this.persistence) {
      await this.persistence.save(content)
      return
    }
    await mkdir(this.dir, { recursive: true })
    const temporary = this.file() + '.tmp'
    await writeFile(temporary, content, 'utf8')
    await rename(temporary, this.file())
  }

  async list(): Promise<CardGroup[]> {
    return this.withLock(async () => (await this.load()).map(group => structuredClone(group)))
  }

  async read(id: string): Promise<CardGroup | null> {
    if (!validId(id)) throw new Error('卡片组标识无效')
    return this.withLock(async () => {
      const group = (await this.load()).find(item => item.id === id)
      return group ? structuredClone(group) : null
    })
  }

  async save(input: CardGroup): Promise<CardGroup> {
    return this.withLock(async () => {
      const next = parseCardGroup(input, { discardDeliveries: true })
      const groups = await this.load()
      const index = groups.findIndex(group => group.id === next.id)
      if (index >= 0 && groups[index].updatedAt !== input.updatedAt) throw new Error('卡片组已在其他窗口更新，请刷新后再保存')
      const saved = { ...next, deliveries: index >= 0 ? groups[index].deliveries : [], updatedAt: laterThan(index >= 0 ? groups[index].updatedAt : '') }
      if (index >= 0) groups[index] = saved
      else {
        if (groups.length >= MAX_GROUPS) throw new Error('卡片组数量已达上限，请清理不再使用的草稿')
        groups.unshift(saved)
      }
      await this.write(groups)
      return structuredClone(saved)
    })
  }

  async remove(id: string): Promise<void> {
    if (!validId(id)) throw new Error('卡片组标识无效')
    return this.withLock(async () => {
      const groups = await this.load()
      const next = groups.filter(group => group.id !== id)
      if (next.length === groups.length) return
      await this.write(next)
    })
  }

  importJson(content: string): CardGroup {
    if (content.length > 64 * 1024 * 1024) throw new Error('卡片组导入文件超过 64MB')
    let parsed: unknown
    try {
      parsed = JSON.parse(content) as unknown
    } catch {
      throw new Error('卡片组导入文件不是有效 JSON')
    }
    const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
    const candidate = record && Array.isArray(record.groups) ? record.groups[0] : record?.group ?? parsed
    return parseCardGroup(candidate, { freshIds: true, discardDeliveries: true })
  }

  async recordDelivery(id: string, expectedUpdatedAt: string, delivery: CardDelivery): Promise<CardGroup> {
    return this.withLock(async () => {
      const groups = await this.load()
      const index = groups.findIndex(group => group.id === id)
      if (index < 0) throw new Error('卡片组不存在')
      if (groups[index].updatedAt !== expectedUpdatedAt) throw new Error('卡片组已更新，请刷新后再交付')
      const pageIds = new Set(groups[index].pages.map(page => page.id))
      const selectedPages = delivery.pageIds
        .map(pageId => groups[index].pages.find(page => page.id === pageId))
        .filter((page): page is CardPage => Boolean(page))
      const nextDelivery = toDelivery({ ...delivery, pages: delivery.pages ?? selectedPages }, pageIds)
      if (groups[index].deliveries.some(item => item.id === nextDelivery.id)) throw new Error('交付记录已存在')
      const next = { ...groups[index], deliveries: [nextDelivery, ...groups[index].deliveries], updatedAt: now() }
      groups[index] = next
      await this.write(groups)
      return structuredClone(next)
    })
  }

  async resolveDelivery(id: string, deliveryId: string, status: 'pushed' | 'failed' | 'published', referenceOrUrl?: string): Promise<CardGroup> {
    return this.withLock(async () => {
      const groups = await this.load()
      const groupIndex = groups.findIndex(group => group.id === id)
      if (groupIndex < 0) throw new Error('卡片组不存在')
      const deliveryIndex = groups[groupIndex].deliveries.findIndex(delivery => delivery.id === deliveryId)
      if (deliveryIndex < 0) throw new Error('交付记录不存在')
      const current = groups[groupIndex].deliveries[deliveryIndex]
      if (status === 'pushed' && current.status !== 'unknown') throw new Error('只有待核对的交付记录可以确认已推送')
      if (status === 'failed' && current.status !== 'unknown') throw new Error('只有待核对的交付记录可以确认失败')
      if (status === 'published' && !['unknown', 'pushed', 'exported', 'failed'].includes(current.status)) {
        throw new Error('该交付记录已经标记为已发布')
      }
      const reference = cleanText(referenceOrUrl, 2_000)
      if (status === 'published' && reference && !validPublishedUrl(current.platform, reference)) {
        throw new Error('发布链接必须是对应平台的 HTTPS 链接')
      }
      const resolved: CardDelivery = {
        ...current,
        status,
        ...(status === 'published' && reference ? { url: reference } : {}),
        ...(status === 'pushed' && reference ? { reference } : {}),
        ...(status === 'failed' && reference ? { error: reference } : {})
      }
      const deliveries = [...groups[groupIndex].deliveries]
      deliveries[deliveryIndex] = resolved
      const next = { ...groups[groupIndex], deliveries, updatedAt: now() }
      groups[groupIndex] = next
      await this.write(groups)
      return structuredClone(next)
    })
  }
}

function validPublishedUrl(platform: CardPlatform, value: string): boolean {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return false
    return platform === 'xiaohongshu'
      ? url.hostname === 'xiaohongshu.com' || url.hostname.endsWith('.xiaohongshu.com')
      : url.hostname === 'mp.weixin.qq.com' || url.hostname.endsWith('.weixin.qq.com')
  } catch {
    return false
  }
}
