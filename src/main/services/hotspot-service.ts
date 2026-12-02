import { createHash } from 'node:crypto'
import type {
  HotItem,
  HotSource,
  HotSourcePreference,
  HotSourceResult,
  HotspotBootstrap
} from '../../shared/contracts.js'
import type { AppDatabase } from '../database.js'
import type { EmbeddedHotService } from './embedded-hot-service.js'
import type { KeyStore } from '../security/key-store.js'
import type { KuaishouCookieService } from './kuaishou-cookie-service.js'

const HOT_LIST_LIMIT = 50

interface UpstreamRoute {
  name?: unknown
  path?: unknown
}

interface UpstreamRegistry {
  code?: unknown
  routes?: unknown
}

interface UpstreamList {
  code?: unknown
  title?: unknown
  subtitle?: unknown
  updateTime?: unknown
  data?: unknown
}

type UpstreamItem = Record<string, unknown>

/**
 * 首次运行时默认展示的平台（其余默认隐藏），顺序即排布顺序：
 * 抖音、微博、知乎、快手、今日头条、哔哩哔哩、36氪、IT之家、腾讯新闻，其余平台殿后。
 */
const DEFAULT_VISIBLE_IDS = [
  'douyin',
  'weibo',
  'zhihu',
  'kuaishou',
  'toutiao',
  'bilibili',
  '36kr',
  'ithome',
  'qq-news',
  'baidu'
]

const PRIMARY_SOURCE_IDS = [
  'douyin',
  'weibo',
  'zhihu',
  'kuaishou',
  'toutiao',
  'bilibili',
  '36kr',
  'ithome',
  'qq-news',
  'baidu'
]

const SOURCE_NAMES: Record<string, string> = {
  '36kr': '36氪',
  '51cto': '51CTO',
  '52pojie': '吾爱破解',
  acfun: 'AcFun',
  baidu: '百度',
  bilibili: '哔哩哔哩',
  coolapk: '酷安',
  csdn: 'CSDN',
  'douban-group': '豆瓣小组',
  'douban-movie': '豆瓣电影',
  douyin: '抖音',
  earthquake: '中国地震台',
  genshin: '原神',
  github: 'GitHub',
  guokr: '果壳',
  hellogithub: 'HelloGitHub',
  history: '历史上的今天',
  honkai: '崩坏3',
  hostloc: '全球主机交流',
  hupu: '虎扑',
  huxiu: '虎嗅',
  ifanr: '爱范儿',
  ithome: 'IT之家',
  'ithome-xijiayi': 'IT之家喜加一',
  jianshu: '简书',
  juejin: '稀土掘金',
  kuaishou: '快手',
  lol: '英雄联盟',
  miyoushe: '米游社',
  'netease-news': '网易新闻',
  ngabbs: 'NGA',
  nodeseek: 'NodeSeek',
  'qq-news': '腾讯新闻',
  sina: '新浪网',
  'sina-news': '新浪新闻',
  sspai: '少数派',
  starrail: '崩坏：星穹铁道',
  thepaper: '澎湃新闻',
  tieba: '百度贴吧',
  toutiao: '今日头条',
  v2ex: 'V2EX',
  weatheralarm: '中央气象台',
  weibo: '微博',
  weread: '微信读书',
  zhihu: '知乎',
  'zhihu-daily': '知乎日报'
}

export class HotspotService {
  private sources: HotSource[] = []

  constructor(
    private readonly embedded: EmbeddedHotService,
    private readonly keyStore?: KeyStore,
    private readonly database?: AppDatabase,
    private readonly kuaishouCookie?: KuaishouCookieService
  ) {}

  async bootstrap(): Promise<HotspotBootstrap> {
    const baseUrl = await this.embedded.start()
    const response = await fetch(`${baseUrl}/all`, {
      signal: AbortSignal.timeout(10_000)
    })
    if (!response.ok) throw new Error(`热点源发现失败（${response.status}）`)
    const payload = await response.json() as UpstreamRegistry
    if (payload.code !== 200 || !Array.isArray(payload.routes)) {
      throw new Error('热点源清单格式无效')
    }

    const sources = payload.routes
      .map((route): HotSource | undefined => this.normalizeSource(route as UpstreamRoute))
      .filter((source): source is HotSource => Boolean(source))
    const primaryOrder = new Map(PRIMARY_SOURCE_IDS.map((id, index) => [id, index]))
    sources.sort((left, right) => {
      const leftOrder = primaryOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER
      const rightOrder = primaryOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER
      return leftOrder - rightOrder || left.displayName.localeCompare(right.displayName, 'zh-CN')
    })
    this.sources = sources
    return {
      service: this.embedded.status(),
      sources,
      preferences: this.defaultOrSavedPreferences(sources)
    }
  }

  /** 已有保存的偏好用保存值；首次运行返回「默认展示 7 平台」的偏好。 */
  private defaultOrSavedPreferences(sources: HotSource[]): HotSourcePreference[] {
    const saved = this.database?.listHotSourcePreferences() ?? []
    if (saved.length) return saved
    const visible = new Set(DEFAULT_VISIBLE_IDS)
    const masterOrder = [...DEFAULT_VISIBLE_IDS]
    for (const source of sources) {
      if (!visible.has(source.id)) masterOrder.push(source.id)
    }
    return sources
      .map((source) => ({
        sourceId: source.id,
        hidden: !visible.has(source.id),
        sortOrder: masterOrder.indexOf(source.id),
        updatedAt: new Date().toISOString()
      }))
      .sort((left, right) => left.sortOrder - right.sortOrder)
  }

  /** 黑马判定：当前排名比 90 分钟~48 小时前的基线跃升 ≥ 10 位 */
  private static readonly SURGE_RANK_JUMP = 10

  async refresh(sourceIds?: string[]): Promise<HotSourceResult[]> {
    if (!this.sources.length) await this.bootstrap()
    const requested = sourceIds?.length
      ? this.sources.filter((source) => sourceIds.includes(source.id))
      : this.sources
    const results = await Promise.all(requested.map((source) => this.fetchSource(source)))
    for (const result of results) {
      if (result.status !== 'ready' || !this.database) continue
      // 快照落库 + 黑马标记：排名跃升是确定性计算，历史不足 90 分钟时不误报
      this.database.recordHotSnapshots(result.source.id, result.items)
      const baselines = this.database.getHotRankBaselines(result.source.id)
      for (const item of result.items) {
        const baseline = baselines.get(item.id)
        if (baseline !== undefined && baseline - item.rank >= HotspotService.SURGE_RANK_JUMP) item.surging = true
      }
    }
    return results
  }

  private normalizeSource(route: UpstreamRoute): HotSource | undefined {
    if (typeof route.name !== 'string' || typeof route.path !== 'string') return undefined
    if (!/^[a-z0-9][a-z0-9/-]*$/i.test(route.name)) return undefined
    return {
      id: route.name,
      path: route.path,
      displayName: SOURCE_NAMES[route.name] ?? route.name
    }
  }

  private async fetchSource(source: HotSource): Promise<HotSourceResult> {
    if (source.id === 'weibo') return this.fetchWeiboHot(source)
    if (source.id === 'kuaishou') return this.fetchKuaishouHot(source)

    const fallback: HotSourceResult = {
      source,
      status: 'error',
      subtitle: '热榜',
      updateTime: new Date().toISOString(),
      items: []
    }

    try {
      const baseUrl = await this.embedded.start()
      const response = await fetch(`${baseUrl}${source.path}?limit=${HOT_LIST_LIMIT}`, {
        signal: AbortSignal.timeout(16_000)
      })
      if (!response.ok) throw new Error(`请求失败（${response.status}）`)
      const contentType = response.headers.get('content-type') ?? ''
      if (!contentType.includes('application/json')) throw new Error('数据源返回了非 JSON 内容')
      const payload = await response.json() as UpstreamList
      if (payload.code !== 200 || !Array.isArray(payload.data)) {
        throw new Error('数据源返回格式无效')
      }

      const sourceTitle = text(payload.title) || source.displayName
      const subtitle = text(payload.subtitle) || '热榜'
      const updateTime = text(payload.updateTime) || new Date().toISOString()
      const ids = new Set<string>()
      const titles = new Set<string>()
      const items = payload.data
        .map((item, index) => this.normalizeItem(
          item as UpstreamItem,
          index,
          source,
          sourceTitle,
          subtitle,
          updateTime
        ))
        .filter((item): item is HotItem => Boolean(item))
        .filter(item => {
          const title = item.title.trim().replace(/\s+/g, ' ')
          if (ids.has(item.id) || (source.id === '36kr' && titles.has(title))) return false
          ids.add(item.id)
          if (source.id === '36kr') titles.add(title)
          return true
        })
        .map((item, index) => ({ ...item, rank: index + 1 }))
      if (!items.length) throw new Error('该平台暂未返回有效热点')

      return {
        source: { ...source, displayName: sourceTitle },
        status: 'ready',
        subtitle,
        updateTime,
        items
      }
    } catch (error) {
      if (source.id === 'baidu') {
        try {
          return await this.fetchBaiduFallback(source)
        } catch {
          // Keep the original adapter error when the fallback also fails.
        }
      }
      const message = error instanceof Error ? error.message : '平台暂时无法获取'
      return {
        ...fallback,
        error: source.id === 'weibo' && message.includes('500')
          ? '微博限制匿名访问'
          : message
      }
    }
  }

  private async fetchBaiduFallback(source: HotSource): Promise<HotSourceResult> {
    const response = await fetch('https://top.baidu.com/board?tab=realtime', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
      },
      signal: AbortSignal.timeout(16_000)
    })
    if (!response.ok) throw new Error(`百度备用源请求失败（${response.status}）`)
    const html = await response.text()
    const match = html.match(/<!--s-data:(.*?)-->/s)
    if (!match?.[1]) throw new Error('百度页面结构已变化')
    const state = JSON.parse(match[1]) as unknown
    const rows = collectBaiduRows(state).slice(0, HOT_LIST_LIMIT)
    if (!rows.length) throw new Error('百度备用源没有返回热点')
    const updateTime = new Date().toISOString()
    const items = rows.map((row, index): HotItem => {
      const title = text(row.word)
      const url = text(row.url) || `https://www.baidu.com/s?wd=${encodeURIComponent(title)}`
      const rawId = text(row.index)
      return {
        id: rawId || createHash('sha1').update(`baidu\n${title}\n${url}`).digest('hex').slice(0, 20),
        title,
        desc: text(row.desc),
        url,
        source: source.id,
        sourceTitle: source.displayName,
        subtitle: '热搜榜',
        updateTime,
        hotValue: formatHotValue(row.hotScore),
        rank: index + 1,
        rawJson: JSON.stringify(row)
      }
    })
    return {
      source,
      status: 'ready',
      subtitle: '热搜榜',
      updateTime,
      items
    }
  }

  private async fetchWeiboHot(source: HotSource): Promise<HotSourceResult> {
    const fallback: HotSourceResult = {
      source,
      status: 'error',
      subtitle: '热搜榜',
      updateTime: new Date().toISOString(),
      items: []
    }
    try {
      const cookie = this.keyStore
        ? (() => {
            try {
              return this.keyStore.readWeiboCookie()
            } catch {
              throw new Error('尚未配置微博登录态，请在“平台设置-微博登录”中粘贴登录 Cookie')
            }
          })()
        : undefined
      if (!cookie) throw new Error('尚未配置微博登录态，请在“平台设置-微博登录”中粘贴登录 Cookie')
      const response = await fetch(WEIBO_HOT_BAND_URL, {
        headers: WEIBO_HEADERS(cookie),
        signal: AbortSignal.timeout(16_000)
      })
      if (response.status === 403 || response.status === 400) {
        throw new Error('微博登录态失效或受限，请重新登录并配置 Cookie')
      }
      if (!response.ok) throw new Error(`微博热榜请求失败（${response.status}）`)
      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        throw new Error('微博返回了验证页面而非数据，请稍后重试')
      }
      const records = collectHotBandRecords(payload)
      if (!records.length) throw new Error('微博热榜暂无有效数据')
      const now = new Date().toISOString()
      const items = records
        .map((row, index) => this.normalizeHotBandItem(row, index, source, now))
        .filter((item): item is HotItem => Boolean(item))
      if (!items.length) throw new Error('微博热榜返回格式无效')
      return {
        source: { ...source, displayName: '微博' },
        status: 'ready',
        subtitle: '实时热搜榜',
        updateTime: now,
        items
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '微博暂时无法获取'
      return { ...fallback, error: message }
    }
  }

  /**
   * 快手热榜：dailyhot-api 的路由在无 Cookie 时会被反爬拒绝（仅返回 63 字节
   * 的拒绝 JSON）。这里用设备 Cookie（隐藏窗口静默引导，无需真实登录）直接
   * 抓取快手首页，解析 Apollo 状态里的 visionHotRank 数据。
   */
  private async fetchKuaishouHot(source: HotSource, forceRefreshCredential = false): Promise<HotSourceResult> {
    const fallback: HotSourceResult = {
      source,
      status: 'error',
      subtitle: '热榜',
      updateTime: new Date().toISOString(),
      items: []
    }
    try {
      if (!this.kuaishouCookie) throw new Error('快手访问凭证服务不可用')
      const credential = await this.kuaishouCookie.ensureCredential(forceRefreshCredential)
      const response = await fetch('https://www.kuaishou.com/?isHome=1', {
        headers: {
          'User-Agent': credential.userAgent,
          Cookie: credential.cookie,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9'
        },
        signal: AbortSignal.timeout(16_000)
      })
      if (!response.ok) throw new Error(`快手热榜请求失败（${response.status}）`)
      const html = await response.text()
      const match = html.match(/window\.__APOLLO_STATE__=(.*);\(function\(\)/s)
      if (!match) throw new Error('快手返回了受限页面')
      const state = JSON.parse(match[1]) as { defaultClient?: Record<string, unknown> } & Record<string, unknown>
      const client = state.defaultClient
      if (!client) throw new Error('快手页面结构已变化')
      const rankKey = Object.keys(client).find((key) => key.includes('visionHotRank'))
      const rank = rankKey ? client[rankKey] as { items?: Array<{ id: string }> } | undefined : undefined
      const itemRefs = rank?.items ?? []
      if (!itemRefs.length) throw new Error('快手热榜暂无有效数据')
      const updateTime = new Date().toISOString()
      const items = itemRefs
        .map((ref, index): HotItem | undefined => {
          const raw = client[ref.id] as Record<string, unknown> | undefined
          if (!raw) return undefined
          const title = text(raw.name)
          if (!title) return undefined
          const photoIds = raw.photoIds as { json?: string[] } | undefined
          const photoId = photoIds?.json?.[0]
          const url = photoId ? `https://www.kuaishou.com/short-video/${photoId}` : 'https://www.kuaishou.com/'
          const rawId = text(raw.id)
          return {
            id: rawId || createHash('sha1').update(`kuaishou\n${title}\n${url}`).digest('hex').slice(0, 20),
            title,
            desc: '',
            url,
            source: source.id,
            sourceTitle: '快手',
            subtitle: '热榜',
            updateTime,
            hotValue: typeof raw.hotValue === 'string' ? raw.hotValue : formatHotValue(raw.hotValue),
            rank: index + 1,
            rawJson: JSON.stringify(raw).slice(0, 4_000)
          }
        })
        .filter((item): item is HotItem => Boolean(item))
      if (!items.length) throw new Error('快手热榜返回格式无效')
      return {
        source: { ...source, displayName: '快手' },
        status: 'ready',
        subtitle: '热榜',
        updateTime,
        items
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '快手暂时无法获取'
      // 凭证失效（受限页面 / 引导失败）：强制重新引导设备 Cookie 再试一次
      if (!forceRefreshCredential && this.kuaishouCookie && /受限|引导失败/.test(message)) {
        return this.fetchKuaishouHot(source, true)
      }
      this.kuaishouCookie?.invalidate()
      return { ...fallback, error: message }
    }
  }

  private normalizeHotBandItem(
    raw: UpstreamItem,
    index: number,
    source: HotSource,
    updateTime: string
  ): HotItem | undefined {
    const title = text(raw.word) || text(raw.note)
    if (!title) return undefined
    const detail = text(raw.word_scheme) || text(raw.note) || text(raw.desc) || ''
    const tag = text(raw.label_name) || text(raw.icon_desc)
    const url = text(raw.scheme) || text(raw.url) || `https://s.weibo.com/weibo?q=${encodeURIComponent(title)}`
    const rawId = text(raw.mid)
    const id = rawId || createHash('sha1')
      .update(`weibo\n${title}\n${url}`)
      .digest('hex')
      .slice(0, HOT_LIST_LIMIT)
    const rank = typeof raw.realpos === 'number' ? raw.realpos : index + 1
    return {
      id,
      title,
      desc: tag ? `${tag}${detail ? ` · ${detail}` : ''}` : detail,
      url,
      source: source.id,
      sourceTitle: '微博',
      subtitle: '实时热搜榜',
      updateTime,
      hotValue: formatHotValue(raw.raw_hot),
      rank,
      rawJson: JSON.stringify(raw)
    }
  }

  private normalizeItem(
    raw: UpstreamItem,
    index: number,
    source: HotSource,
    sourceTitle: string,
    subtitle: string,
    updateTime: string
  ): HotItem | undefined {
    const title = text(raw.title)
    if (!title) return undefined
    const url = text(raw.url) || text(raw.mobileUrl)
    const rawId = text(raw.id)
    const id = rawId || createHash('sha1')
      .update(`${source.id}\n${title}\n${url}`)
      .digest('hex')
      .slice(0, HOT_LIST_LIMIT)

    return {
      id,
      title,
      desc: text(raw.desc),
      pic: text(raw.pic) || text(raw.cover) || undefined,
      url,
      source: source.id,
      sourceTitle,
      subtitle,
      updateTime,
      hotValue: formatHotValue(raw.hot),
      rank: index + 1,
      rawJson: JSON.stringify(raw)
    }
  }
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function collectBaiduRows(value: unknown): UpstreamItem[] {
  const rows: UpstreamItem[] = []
  const visit = (current: unknown): void => {
    if (Array.isArray(current)) {
      for (const item of current) visit(item)
      return
    }
    if (!current || typeof current !== 'object') return
    const record = current as UpstreamItem
    if (text(record.word)) rows.push(record)
    for (const nested of Object.values(record)) visit(nested)
  }
  visit(value)
  return rows
}

function formatHotValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`
  if (value >= 10_000) return `${(value / 10_000).toFixed(value >= 100_000 ? 0 : 1)}万`
  return new Intl.NumberFormat('zh-CN').format(value)
}

const WEIBO_HOT_BAND_URL = 'https://weibo.com/ajax/statuses/hot_band'

function WEIBO_HEADERS(cookie?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Referer: 'https://weibo.com/',
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest'
  }
  if (cookie) headers.Cookie = cookie
  return headers
}

function collectHotBandRecords(payload: unknown): UpstreamItem[] {
  if (!payload || typeof payload !== 'object') return []
  const record = payload as Record<string, unknown>
  if (record.ok !== 1) return []
  const data = record.data
  if (!data || typeof data !== 'object') return []
  const rows = Array.isArray((data as Record<string, unknown>).band_list)
    ? (data as Record<string, unknown>).band_list
    : (data as Record<string, unknown>).realtime
  if (!Array.isArray(rows)) return []
  const filtered = rows.filter((row): row is Record<string, unknown> =>
    Boolean(row) && typeof row === 'object'
  )
  const skipped = ['推荐', '要闻', '话题榜', '文娱榜', '体育榜', '同城榜']
  const seen = new Set<string>()
  const output: UpstreamItem[] = []
  for (const row of filtered) {
    const word = text(row.word) || text(row.note)
    if (!word || seen.has(word)) continue
    seen.add(word)
    const category = text(row.category)
    if (category && skipped.includes(category)) continue
    output.push(row)
  }
  output.sort((left, right) => {
    const l = typeof left.realpos === 'number' ? left.realpos : Number.MAX_SAFE_INTEGER
    const r = typeof right.realpos === 'number' ? right.realpos : Number.MAX_SAFE_INTEGER
    return l - r
  })
  return output.slice(0, HOT_LIST_LIMIT)
}
