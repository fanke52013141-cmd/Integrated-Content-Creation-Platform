import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EmbeddedHotService } from '../src/main/services/embedded-hot-service.js'
import { HotspotService } from '../src/main/services/hotspot-service.js'
import type { KeyStore } from '../src/main/security/key-store.js'

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}

function embeddedStub(): EmbeddedHotService {
  return {
    start: async () => 'http://127.0.0.1:45678',
    status: () => ({
      mode: 'embedded',
      state: 'ready',
      version: '2.0.8',
      routeCount: 2
    })
  } as EmbeddedHotService
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('HotspotService', () => {
  it('discovers sources and normalizes upstream items without rewriting titles', async () => {
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/all')) {
        return jsonResponse({
          code: 200,
          routes: [
            { name: 'ithome', path: '/ithome' },
            { name: 'bilibili', path: '/bilibili' }
          ]
        })
      }
      return jsonResponse({
        code: 200,
        title: 'IT之家',
        updateTime: '2026-07-28T02:00:00.000Z',
        data: [
          {
            id: 42,
            title: '原样保留的热点标题',
            desc: '描述',
            hot: 125_000,
            url: 'https://example.com/item'
          }
        ]
      })
    })
    vi.stubGlobal('fetch', request)

    const service = new HotspotService(embeddedStub())
    const bootstrap = await service.bootstrap()
    const [result] = await service.refresh(['ithome'])

    expect(bootstrap.sources.map((source) => source.id)).toEqual(['bilibili', 'ithome'])
    expect(result.status).toBe('ready')
    expect(result.items[0]).toMatchObject({
      id: '42',
      title: '原样保留的热点标题',
      hotValue: '13万',
      source: 'ithome',
      rank: 1
    })
  })

  it('requests up to 50 rows and preserves ranks past 20', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/all')) return jsonResponse({ code: 200, routes: [{ name: 'ithome', path: '/ithome' }] })
      return jsonResponse({
        code: 200,
        data: Array.from({ length: 35 }, (_, index) => ({
          id: index + 1, title: '热点 ' + (index + 1), url: 'https://example.com/' + index
        }))
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const service = new HotspotService(embeddedStub())
    await service.bootstrap()
    const [result] = await service.refresh(['ithome'])
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/ithome?limit=50'))).toBe(true)
    expect(result.items).toHaveLength(35)
    expect(result.items[34].rank).toBe(35)
  })

  it('deduplicates 36kr rows and numbers the visible results in upstream order', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith('/all')) {
        return jsonResponse({ code: 200, routes: [{ name: '36kr', path: '/36kr' }] })
      }
      return jsonResponse({ code: 200, data: [
        { id: 1, title: '首条', hot: 10 },
        {},
        { id: 2, title: '第二条', hot: 99 },
        { id: 1, title: '重复 ID' },
        { id: 3, title: '第二条' },
        { id: 4, title: '第三条' }
      ] })
    }))
    const service = new HotspotService(embeddedStub())
    const [result] = await service.refresh(['36kr'])
    expect(result.items.map(({ title, rank }) => [title, rank])).toEqual([
      ['首条', 1], ['第二条', 2], ['第三条', 3]
    ])
  })

  it('isolates a broken platform as an error result', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith('/all')) {
        return jsonResponse({
          code: 200,
          routes: [{ name: 'ithome', path: '/ithome' }]
        })
      }
      return new Response('<html>upstream failed</html>', {
        status: 500,
        headers: { 'content-type': 'text/html' }
      })
    }))

    const service = new HotspotService(embeddedStub())
    await service.bootstrap()
    const [result] = await service.refresh(['ithome'])

    expect(result.status).toBe('error')
    expect(result.items).toEqual([])
    expect(result.error).toBe('请求失败（500）')
  })

  it('reports a clear error when Weibo login cookie is not configured', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith('/all')) {
        return jsonResponse({
          code: 200,
          routes: [{ name: 'weibo', path: '/weibo' }]
        })
      }
      return jsonResponse({ ok: 1, data: { band_list: [] } })
    }))

    const service = new HotspotService(embeddedStub())
    await service.bootstrap()
    const [result] = await service.refresh(['weibo'])

    expect(result.status).toBe('error')
    expect(result.error).toBe('尚未配置微博登录态，请在“平台设置-微博登录”中粘贴登录 Cookie')
  })

  it('fetches Weibo hot band with the stored cookie and parses band_list', async () => {
    const keyStore = { readWeiboCookie: () => 'SUB=test; SCF=test' } as unknown as KeyStore
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/all')) {
        return jsonResponse({
          code: 200,
          routes: [{ name: 'weibo', path: '/weibo' }]
        })
      }
      if (url.includes('hot_band')) {
        return jsonResponse({
          ok: 1,
          http_code: 200,
          data: {
            band_list: [
              { realpos: 1, note: '问界儿童车售价15800', word_scheme: '#问界儿童车售价15800#', raw_hot: 12345678 },
              { realpos: 2, note: '某话题热度飙升', raw_hot: 999000 }
            ]
          }
        })
      }
      return jsonResponse({ ok: 1, data: { band_list: [] } })
    }))

    const service = new HotspotService(embeddedStub(), keyStore)
    await service.bootstrap()
    const [result] = await service.refresh(['weibo'])

    expect(result.status).toBe('ready')
    expect(result.items).toHaveLength(2)
    expect(result.items[0]).toMatchObject({
      rank: 1,
      title: '问界儿童车售价15800',
      source: 'weibo',
      sourceTitle: '微博'
    })
    expect(result.items[0].hotValue).toBe('1235万')
  })

  it('falls back to the current Baidu page structure when the bundled parser returns no items', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/all')) {
        return jsonResponse({
          code: 200,
          routes: [{ name: 'baidu', path: '/baidu' }]
        })
      }
      if (url.includes('top.baidu.com')) {
        return new Response(
          '<!--s-data:{"currentBoard":{"cards":[{"content":[{"content":[{"index":1,"word":"百度热点","url":"https://m.baidu.com/s?word=test","hotScore":123456}]}]}]}}-->',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        )
      }
      return jsonResponse({ code: 200, title: '百度', data: [] })
    }))

    const service = new HotspotService(embeddedStub())
    await service.bootstrap()
    const [result] = await service.refresh(['baidu'])

    expect(result.status).toBe('ready')
    expect(result.items[0]).toMatchObject({
      title: '百度热点',
      rank: 1,
      hotValue: '12万'
    })
  })
})
