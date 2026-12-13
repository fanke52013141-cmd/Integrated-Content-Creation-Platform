import JSZip from 'jszip'
import { load } from 'cheerio'

const MiB = 1024 * 1024

/** 先流式核算真实解压大小；不能信任压缩文件头，也不能把整个包展开到内存或磁盘。 */
export async function inspectWordArchive(buffer: Buffer, warnings: Set<string>): Promise<number[]> {
  if (buffer.length > 15 * MiB) throw new Error('DOCX 超过 15MB 上限，请拆分后再导入')
  const zip = await JSZip.loadAsync(buffer)
  const entries = Object.values(zip.files)
  if (entries.length > 2048) throw new Error('DOCX 内部文件过多，请拆分后再导入')
  let total = 0
  const parts = new Map<string, string>()
  for (const entry of entries) {
    if (entry.dir) continue
    const xml = /\.(xml|rels)$/i.test(entry.name)
    const chunks: Buffer[] = []
    let size = 0
    await new Promise<void>((resolve, reject) => {
      const stream = entry.nodeStream()
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length
        total += chunk.length
        if (total > 48 * MiB || size > (xml ? 8 : 15) * MiB) {
          stream.pause()
          reject(new Error('DOCX 解压后内容过大，请拆分或压缩图片后再导入'))
          return
        }
        if (xml) chunks.push(chunk)
      }).once('error', reject).once('end', resolve)
    })
    if (!xml) continue
    const text = Buffer.concat(chunks).toString('utf8')
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new Error('DOCX 包含不支持的 XML 声明')
    if (entry.name === 'word/document.xml' || entry.name === 'word/numbering.xml') parts.set(entry.name, text)
  }
  const document = parts.get('word/document.xml')
  const numbering = parts.get('word/numbering.xml')
  if (document && /<(?:w:(?:pict|object)|m:oMath|c:chart)\b/.test(document)) {
    warnings.add('公式、图表或嵌入对象不能完整转换，请与 Word 原件核对')
  }
  return document && numbering ? readOrderedNumbers(document, numbering, warnings) : []
}

type Level = { start: number; format: string }

/**
 * Mammoth 只输出 ol/li，不保留 Word 的起始序号或重新编号。
 * 同一个 numId 在段落后继续计数；父级递增时重置下级。实际条数对不上时不盲套序号。
 */
function readOrderedNumbers(document: string, numbering: string, warnings: Set<string>): number[] {
  const n = load(numbering, { xml: true })
  const definitions = new Map<string, Level>()
  const styles = new Map<string, string>()
  const instances = new Map<string, string>()
  const firstInstance = new Map<string, string>()
  const overrides = new Map<string, number>()
  n('w\\:abstractNum > w\\:lvl').each((_, level) => {
    const item = n(level)
    const id = item.parent().attr('w:abstractNumId')
    const key = `${id}:${item.attr('w:ilvl') ?? '0'}`
    const format = item.children('w\\:numFmt').attr('w:val') ?? 'decimal'
    const start = Number(item.children('w\\:start').attr('w:val') ?? 1)
    definitions.set(key, { start, format })
    const style = item.children('w\\:pStyle').attr('w:val')
    if (style) styles.set(style, key)
  })
  n('w\\:num').each((_, instance) => {
    const item = n(instance)
    const id = item.attr('w:numId')
    const abstract = item.children('w\\:abstractNumId').attr('w:val')
    if (!id || !abstract) return
    instances.set(id, abstract)
    if (!firstInstance.has(abstract)) firstInstance.set(abstract, id)
    item.children('w\\:lvlOverride').each((_, override) => {
      const level = n(override)
      const value = level.children('w\\:startOverride').attr('w:val') ?? level.find('w\\:lvl > w\\:start').attr('w:val')
      if (value !== undefined) overrides.set(`${id}:${level.attr('w:ilvl') ?? '0'}`, Number(value))
    })
  })

  const d = load(document, { xml: true })
  const result: number[] = []
  const counters = new Map<string, number[]>()
  d('w\\:p > w\\:pPr').each((_, properties) => {
    const props = d(properties)
    const num = props.children('w\\:numPr')
    const style = props.children('w\\:pStyle').attr('w:val') ?? ''
    const [styleId, styleDepth] = styles.get(style)?.split(':') ?? []
    const id = num.children('w\\:numId').attr('w:val') ?? firstInstance.get(styleId)
    if (!id || id === '0') return
    const depth = Number(num.children('w\\:ilvl').attr('w:val') ?? styleDepth ?? 0)
    const def = definitions.get(`${instances.get(id)}:${depth}`)
    if (!def || !Number.isInteger(depth) || depth < 0 || depth > 8) return
    if (depth > 4) warnings.add('超过五级的列表可能丢失层级，请核对缩进和编号')
    const counts = counters.get(id) ?? []
    counts.length = depth + 1
    counters.set(id, counts)
    if (def.format === 'bullet') return
    if (def.format !== 'decimal') warnings.add('特殊编号样式已转为阿拉伯数字，请核对列表')
    const start = overrides.get(`${id}:${depth}`) ?? def.start
    const current = (counts[depth] ?? (start - 1)) + 1
    if (!Number.isInteger(current) || current < 0 || current > 999_999_999) {
      warnings.add('超出 Markdown 支持范围的起始序号已从 1 开始')
      counts[depth] = 1
    } else counts[depth] = current
    result.push(counts[depth])
  })
  return result
}
