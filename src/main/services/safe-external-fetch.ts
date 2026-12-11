import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

export function isPrivateOrReservedIp(ip: string): boolean {
  const value = ip.toLowerCase().replace(/^\[|\]$/g, '')
  if (isIP(value) === 6) {
    // IPv4-mapped, local, multicast and non-global IPv6 are rejected.
    const first = parseInt(value.split(':')[0] || '0', 16)
    return first < 0x2000 || first > 0x3fff || value.startsWith('2001:db8:')
  }
  const p = value.split('.').map(Number)
  if (isIP(value) !== 4) return true
  const [a, b] = p
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19))
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return !host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || (Boolean(isIP(host)) && isPrivateOrReservedIp(host))
}

type Resolver = (host: string) => Promise<string[]>
const defaultResolver: Resolver = async host => (await lookup(host, { all: true })).map(record => record.address)

/** Each redirect is resolved and checked independently; the checked IP is used for the actual connection. */
export async function safeExternalFetch(input: string, maxBytes: number, options: { fetcher?: typeof fetch; resolveDns?: Resolver } = {}): Promise<{ bytes: Uint8Array; url: string }> {
  let url = new URL(input)
  const deadline = Date.now() + 20_000
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || isBlockedHostname(url.hostname)) throw new Error('出于安全限制，不允许抓取本机或内网地址')
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const addresses = isIP(host) ? [host] : await (options.resolveDns ?? defaultResolver)(host)
    if (!addresses.length || addresses.some(isPrivateOrReservedIp)) throw new Error('目标域名解析到内网地址，已拒绝抓取')
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('抓取超时')
    if (options.fetcher) {
      const response = await options.fetcher(url.toString(), { redirect: 'manual', signal: AbortSignal.timeout(remaining) })
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) { url = new URL(response.headers.get('location')!, url); continue }
      if (!response.ok) throw new Error(`网页抓取失败（HTTP ${response.status}）`)
      const reader = response.body?.getReader()
      const chunks: Uint8Array[] = []; let size = 0
      if (reader) while (true) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > maxBytes) { await reader.cancel(); throw new Error('下载内容超过大小上限') }; chunks.push(part.value) }
      return { bytes: Buffer.concat(chunks), url: url.toString() }
    }
    const result = await new Promise<{ status: number; location?: string; bytes: Uint8Array }>((resolve, reject) => {
      const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; HeartFlow/1.0)', accept: '*/*' },
        family: isIP(addresses[0]) as 4 | 6,
        lookup: (_hostname, _options, callback) => callback(null, addresses[0], isIP(addresses[0]) as 4 | 6),
        signal: AbortSignal.timeout(remaining)
      }, response => {
        const status = response.statusCode ?? 0
        if (status >= 300 && status < 400 && response.headers.location) { response.resume(); resolve({ status, location: response.headers.location, bytes: new Uint8Array() }); return }
        if (status < 200 || status >= 300) { response.resume(); reject(new Error(`网页抓取失败（HTTP ${status}）`)); return }
        const chunks: Buffer[] = []; let size = 0
        response.on('data', (chunk: Buffer) => { size += chunk.length; if (size > maxBytes) response.destroy(new Error('下载内容超过大小上限')); else chunks.push(chunk) })
        response.on('error', reject)
        response.on('end', () => resolve({ status, bytes: Buffer.concat(chunks) }))
      })
      req.on('error', reject); req.end()
    })
    if (result.location) { url = new URL(result.location, url); continue }
    return { bytes: result.bytes, url: url.toString() }
  }
  throw new Error('网页重定向次数过多')
}
