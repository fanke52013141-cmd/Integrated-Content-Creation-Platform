import { CARD_SOURCE_AI_MAX_LENGTH } from '../../shared/publish-cards.js'
import type { CardAngle, CardPage, CardPublishForm } from '../../shared/publish-cards.js'
import type { ModelGateway } from '../gateway/model-gateway.js'
import { GatewayError } from '../gateway/types.js'

export interface GeneratePublishCardsInput {
  providerId: string
  model: string
  articleTitle: string
  markdown: string
  angle: CardAngle
  customAngle?: string
  signal?: AbortSignal
}

export interface GeneratePublishCardsResult {
  title: string
  pages: Array<Omit<CardPage, 'id' | 'image'>>
  xiaohongshu: Omit<CardPublishForm, 'pageIds'>
  wechatNewspic: Omit<CardPublishForm, 'pageIds'>
  providerId: string
  model: string
  latencyMs: number
}

const PAGE_TYPES = new Set<CardPage['type']>(['cover', 'point', 'steps', 'screenshot', 'image'])

const angleInstructions: Record<CardAngle, string> = {
  update: '把文章转为“更新速读”，说明发生了什么、适用谁、需要做什么。',
  tutorial: '把文章转为“工具实操”，用可复现步骤解释如何解决一个问题。',
  comparison: '把文章转为“工具对比”，以一个场景给出清晰选择建议。',
  custom: '按用户指定的自定义切入点组织。'
}

/**
 * Deliberately depends only on the model gateway. The caller owns article
 * retrieval and the card store owns IDs and persistence, so this service can
 * be used for imported or in-memory article content without a hidden database
 * dependency.
 */
export class PublishCardGenerationService {
  constructor(private readonly gateway: ModelGateway) {}

  async generate(input: GeneratePublishCardsInput): Promise<GeneratePublishCardsResult> {
    const markdown = input.markdown.trim()
    if (!markdown) throw new Error('文章正文为空，无法生成图文卡片')
    if (input.angle === 'custom' && !input.customAngle?.trim()) throw new Error('自定义切入点不能为空')
    if (markdown.length > CARD_SOURCE_AI_MAX_LENGTH) throw new Error('AI 提炼最多处理 20,000 字符，未向模型发送或截断正文。请分篇后再试')
    const body = markdown
    const response = await this.gateway.chat({
      providerId: input.providerId,
      model: input.model,
      temperature: 0.55,
      maxTokens: 5_000,
      jsonMode: true,
      signal: input.signal,
      messages: [
        {
          role: 'system',
          content: [
            '你把一篇中文文章改写为可编辑的小红书图文卡片方案。',
            '只返回 JSON，不要 markdown、解释或代码围栏。',
            'JSON 结构：{"title":"卡片组标题","pages":[{"type":"cover|point|steps|screenshot|image","title":"每页标题","text":"每页正文"}],"xiaohongshu":{"title":"不超过20字标题","body":"发布正文","topics":"#话题 #话题","digest":""},"wechatNewspic":{"title":"不超过32字标题","body":"","topics":"","digest":"不超过120字摘要"}}。',
            'pages 必须有 2 到 10 页。第一张 type 必须是 cover，其余页用 point、steps、screenshot 或 image。每页只能表达一个清晰要点。',
            '正文只根据原文写作。原文没有依据的事实、日期、数字、工具能力必须省略。不要把所有原文都搬到图片上。'
          ].join('\n')
        },
        {
          role: 'user',
          content: [
            '<文章标题>' + escapeXml(input.articleTitle) + '</文章标题>',
            '<内容方向>' + angleInstructions[input.angle] + (input.angle === 'custom' ? ' 自定义要求：' + escapeXml(input.customAngle!.trim()) : '') + '</内容方向>',
            '<文章正文>\n' + escapeXml(body) + '\n</文章正文>'
          ].join('\n\n')
        }
      ]
    }, { signal: input.signal })

    const parsed = parsePublishCardsJson(response.content)
    return { ...parsed, providerId: response.providerId, model: response.model, latencyMs: response.latencyMs }
  }
}

export function parsePublishCardsJson(content: string): Omit<GeneratePublishCardsResult, 'providerId' | 'model' | 'latencyMs'> {
  const candidates = [
    content.trim(),
    content.match(/\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}/i)?.[1]?.trim(),
    jsonObject(content)
  ].filter((value): value is string => Boolean(value))
  for (const candidate of candidates) {
    try {
      return parseObject(JSON.parse(candidate) as unknown)
    } catch (error) {
      if (error instanceof GatewayError) throw error
    }
  }
  throw new GatewayError('ParseError', '模型未返回可识别的图文卡片 JSON，请重试或更换模型')
}

function parseObject(raw: unknown): Omit<GeneratePublishCardsResult, 'providerId' | 'model' | 'latencyMs'> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new GatewayError('ParseError', '图文卡片结果不是对象')
  const record = raw as Record<string, unknown>
  const title = clean(record.title, 160) || '未命名图文卡片'
  if (!Array.isArray(record.pages) || record.pages.length < 2 || record.pages.length > 10) {
    throw new GatewayError('ParseError', '图文卡片需要 2 到 10 页')
  }
  const pages = record.pages.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new GatewayError('ParseError', '第 ' + (index + 1) + ' 张卡片格式无效')
    const page = item as Record<string, unknown>
    const type = page.type
    if (typeof type !== 'string' || !PAGE_TYPES.has(type as CardPage['type'])) throw new GatewayError('ParseError', '第 ' + (index + 1) + ' 张卡片类型无效')
    if (index === 0 && type !== 'cover') throw new GatewayError('ParseError', '第一张卡片必须是封面')
    const pageTitle = clean(page.title, 160)
    const text = clean(page.text, 4_000)
    if (!pageTitle && !text) throw new GatewayError('ParseError', '第 ' + (index + 1) + ' 张卡片缺少标题和正文')
    return { type: type as CardPage['type'], title: pageTitle, text }
  })
  return {
    title,
    pages,
    xiaohongshu: parseForm(record.xiaohongshu, { titleLimit: 20, requireBody: true }),
    wechatNewspic: parseForm(record.wechatNewspic, { titleLimit: 32, digestLimit: 120 })
  }
}

function parseForm(raw: unknown, options: { titleLimit: number; digestLimit?: number; requireBody?: boolean }): Omit<CardPublishForm, 'pageIds'> {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const title = clean(record.title, options.titleLimit)
  const body = clean(record.body, 4_000)
  if (!title) throw new GatewayError('ParseError', '发布标题为空')
  if (options.requireBody && !body) throw new GatewayError('ParseError', '小红书发布正文为空')
  return { title, body, topics: clean(record.topics, 500), digest: clean(record.digest, options.digestLimit ?? 120) }
}

function clean(raw: unknown, limit: number): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, limit) : ''
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function jsonObject(content: string): string | undefined {
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')
  return start >= 0 && end > start ? content.slice(start, end + 1) : undefined
}
