type ImageItem = { b64_json?: string; url?: string }

export interface ImageResponse {
  model?: string
  data?: ImageItem[]
  error?: { message?: string }
  message?: string
  id?: string
  task_id?: string
  status?: string
  progress?: number
  result?: ImageItem & { data?: ImageItem[] }
  billing?: { cost_usd?: string | number }
}

export function parseImageResponse(raw: string): ImageResponse {
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an image response object')
  return value as ImageResponse
}

export function imageTaskStatus(response: ImageResponse): string {
  return typeof response.status === 'string' ? response.status.trim().toLowerCase() : ''
}

export function isFailedImageStatus(status: string): boolean {
  return /^(?:fail(?:ed)?|error|cancell?ed|rejected)$/.test(status)
}

export function isCompleteImageStatus(status: string): boolean {
  return /^(?:completed|succeeded|success|done)$/.test(status)
}

export function isImageTaskId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)
}

export function imageTaskId(response: ImageResponse): string | undefined {
  if (isImageTaskId(response.task_id)) return response.task_id
  // 有些同步供应商也返回 id，但它只是请求标识。没有任务状态时不能拿它去续查。
  return imageTaskStatus(response) && isImageTaskId(response.id) ? response.id : undefined
}

export function imageItems(response: ImageResponse): ImageItem[] {
  return [
    ...(Array.isArray(response.result?.data) ? response.result.data : []),
    ...(response.result ? [response.result] : []),
    ...(Array.isArray(response.data) ? response.data : [])
  ].filter(item => item && (typeof item.b64_json === 'string' && item.b64_json.trim() || typeof item.url === 'string' && item.url.trim()))
}

export function imageCost(response: ImageResponse): number | undefined {
  const value = response.billing?.cost_usd
  const cost = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined
}

/** 只接受资产层能处理的文件类型；避免把 HTML 错误页或者无效 Base64 当作生图成功。 */
export function hasImageSignature(buffer: Buffer): boolean {
  return buffer.length > 24 && (
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
    (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP')
  )
}

export function safeImageProviderMessage(value: unknown, apiKey: string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const message = apiKey ? value.split(apiKey).join('[已隐藏]') : value
  return message.replace(/https?:\/\/[^\s）)、，。；]+/gi, '[已隐藏的地址]').replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]').slice(0, 300)
}
