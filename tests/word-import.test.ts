import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load } from 'cheerio'
import JSZip from 'jszip'
import { AppDatabase } from '../src/main/database.js'
import { ArticleLayoutService, renderLayoutMarkdown } from '../src/main/services/article-layout-service.js'
import { ContentImportService, docxToMarkdown, htmlToMarkdown } from '../src/main/services/content-import-service.js'
import { VisualAssetService } from '../src/main/services/visual-asset-service.js'
import { adoptedArticleImages } from '../src/main/services/adopted-article-images.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
const picker = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showOpenDialog: picker } }))

// 用真实 OOXML 文件走 Mammoth，不替换转换器、排版器、SQLite 或图片服务。
async function fixture(options: { remote?: boolean; image?: Buffer; start?: number; repeat?: boolean } = {}) {
  const zip = new JSZip()
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships'
  const picture = `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="岗位图" descr="示意色标"/>
    <a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:${options.remote ? 'link' : 'embed'}="pic1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>
    </wp:inline></w:drawing></w:r></w:p>`
  const entry = (depth: number, text: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const cell = (text: string, props = '') => `<w:tc><w:tcPr>${props}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
  zip.file('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>
    <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file('_rels/.rels', `<Relationships xmlns="${pkg}"><Relationship Id="root" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="${pkg}">
    <Relationship Id="pic1" Type="${rel}/image" ${options.remote ? 'TargetMode="External" Target="https://invalid.example/image.png"' : 'Target="media/pic.png"'}/>
    </Relationships>`)
  zip.file('word/styles.xml', `<w:styles xmlns:w="${word}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/></w:style></w:styles>`)
  zip.file('word/numbering.xml', `<w:numbering xmlns:w="${word}"><w:abstractNum w:abstractNumId="5">
    <w:lvl w:ilvl="0"><w:start w:val="2"/><w:numFmt w:val="decimal"/></w:lvl>
    <w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="5"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${options.start ?? 3}"/></w:lvlOverride></w:num>
    </w:numbering>`)
  zip.file('word/document.xml', `<w:document xmlns:w="${word}" xmlns:r="${rel}"
    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>岗位公告</w:t></w:r></w:p>
    ${entry(0, '材料甲')}${entry(1, '身份证')}${entry(0, '材料乙')}
    <w:tbl><w:tr>${cell('岗位|人数', '<w:gridSpan w:val="2"/>')}</w:tr>
    <w:tr>${cell('综合岗', '<w:vMerge w:val="restart"/>')}${cell('12')}</w:tr>
    <w:tr>${cell('', '<w:vMerge/>')}${cell('14')}</w:tr></w:tbl>
    ${picture}<w:p><w:r><w:t>图1：岗位示意</w:t></w:r></w:p>${options.repeat ? picture : ''}
    </w:body></w:document>`)
  if (!options.remote) zip.file('word/media/pic.png', options.image ?? png)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'moliu-word-'))
  const path = join(dir, '公告.docx')
  const images = join(dir, 'images')
  const db = new AppDatabase(join(dir, 'app.db'))
  const service = new ContentImportService(db, new VisualAssetService(db, {} as never, images))
  const preview = async (file: Buffer) => {
    writeFileSync(path, file)
    picker.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
    const picked = await service.pickFile('article')
    return service.preview({ kind: 'article', filePath: picked!.path })
  }
  return { db, images, service, preview, close() { db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('Word → 可编辑文章 → 排版', () => {
  it('保留 Word 起始序号、层级、合并格坐标与图片位置；新版本不覆盖历史图片', async () => {
    const s = setup()
    try {
      const file = await fixture()
      const preview = await s.preview(file)
      expect(preview.errors).toEqual([])
      expect(preview.items[0].title).toBe('岗位公告')
      expect(preview.items[0].rawMarkdown).toContain('3. 材料甲')
      expect(preview.items[0].rawMarkdown).toContain('4. 材料乙')
      expect(preview.warnings.join('；')).toContain('合并单元格')
      expect(preview.items[0].visualAssetCount).toBe(1)
      expect(JSON.stringify(preview)).not.toMatch(/base64|"data":|iVBORw0KGgo/)
      expect(existsSync(s.images)).toBe(false)
      expect(s.db.listVisualAssets()).toEqual([])
      const result = await s.service.commit({ token: preview.token })
      expect(result.failed).toEqual([])
      const saved = s.db.getArticle(result.created[0].id)!
      expect(saved.rawMarkdown).toBe(preview.items[0].rawMarkdown)
      expect(saved.importSource?.format).toBe('docx')
      const source = s.db.listArtifactImports('article', saved.id)[0]
      expect(source.version_id).toBe(saved.currentVersionId)
      expect(JSON.parse(source.source_json).word.tables).toEqual([{ rows: 3, columns: 2, markdownSha256: expect.stringMatching(/^[a-f0-9]{64}$/), spans: [
        { row: 0, col: 0, rowSpan: 1, colSpan: 2 }, { row: 1, col: 0, rowSpan: 2, colSpan: 1 }
      ] }])
      const asset = adoptedArticleImages(saved.rawMarkdown, s.db.listVisualAssets())[0]
      expect(readFileSync(join(s.images, asset.fileName))).toEqual(png)
      expect(s.db.listVisualPacks(saved.id)[0].articleVersionId).toBe(saved.currentVersionId)
      expect(s.db.listVisualPacks(saved.id)[0].inlineImages[0].alt).toBe('示意色标')
      const layout = new ArticleLayoutService(s.db).create({ articleId: saved.id, platform: 'wechat' })
      const $ = load(layout.html)
      expect($('ol').attr('start')).toBe('3')
      expect($('ol > li > ul > li').text()).toContain('身份证')
      expect($('tr').length).toBe(3)
      expect($('th,td').toArray().map(c => $(c).text().trim())).toEqual(['岗位|人数', '', '综合岗', '12', '', '14'])
      expect($('img').attr('src')).toBe(asset.url)
      expect($('img').attr('alt')).toBe('示意色标')
      expect($('img').attr('title')).toBe('图1：岗位示意')
      expect(saved.rawMarkdown.match(/图1：岗位示意/g)).toHaveLength(1)

      s.db.setArticleLocked(saved.id, true)
      const again = await s.preview(file)
      expect(again.items[0].existing?.artifactId).toBe(saved.id)
      const next = await s.service.commit({ token: again.token, mode: 'new-version' })
      expect(next.failed).toEqual([])
      const updated = s.db.getArticle(saved.id)!
      expect(updated.versionCount).toBe(2)
      expect(updated.status).toBe('draft')
      expect(updated.versions.find(v => v.id === saved.currentVersionId)?.rawMarkdown).toBe(saved.rawMarkdown)
      expect(readFileSync(join(s.images, asset.fileName))).toEqual(png)
      expect(s.db.listVisualAssets()).toHaveLength(2)
    } finally { s.close() }
  })

  it('跨库写入失败时撤回已写图片、正文和配图记录；允许用同一预览重试', async () => {
    const s = setup()
    try {
      const preview = await s.preview(await fixture())
      vi.spyOn(s.db, 'recordArtifactImport').mockImplementationOnce(() => { throw new Error('模拟写入失败') })
      const failed = await s.service.commit({ token: preview.token })
      expect(failed.failed[0].message).toContain('模拟写入失败')
      expect(failed.created).toHaveLength(0)
      expect(readdirSync(s.images)).toEqual([])
      expect(s.db.listVisualAssets()).toEqual([])
      expect(s.db.listVisualPacks()).toEqual([])
      expect(s.db.listArticles()).toEqual([])
      const retried = await s.service.commit({ token: preview.token })
      expect(retried.failed).toEqual([])
      expect(readdirSync(s.images)).toHaveLength(1)
    } finally { s.close() }
  })

  it('相同图片只缓存和落盘一份；过期预览主动清除，不写文件', async () => {
    const s = setup()
    try {
      const file = await fixture({ repeat: true })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const preview = await s.preview(file)
      expect(preview.items[0].visualAssetCount).toBe(1)
      expect(preview.items[0].rawMarkdown?.match(/moliu-asset:/g)).toHaveLength(2)
      vi.advanceTimersByTime(15 * 60 * 1000)
      await expect(s.service.commit({ token: preview.token })).rejects.toThrow('预览已过期')
      expect(existsSync(s.images)).toBe(false)
    } finally { s.close() }
  })

  it('禁用外部图片、无效图片和缺少图片服务时均给出占位与提醒，不读网络', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const cases = [await docxToMarkdown(await fixture({ remote: true })), await docxToMarkdown(await fixture({ image: Buffer.from('<svg/>') })), await docxToMarkdown(await fixture(), false)]
    for (const result of cases) {
      expect(result.warnings.join('；')).toContain('图片')
      expect(result.markdown).toContain('【图片待补：图1：岗位示意】')
      expect(result.markdown).not.toMatch(/https?:|data:|moliu-asset:/)
      expect(result.images).toEqual([])
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('过滤脚本、样式、危险链接和 Markdown 伪装；保留常规链接、换行与多层编号', () => {
    const md = htmlToMarkdown(`<script>alert(1)</script><iframe src="file:///private"></iframe><style>body { color:red }</style>
      <p onclick="javascript:alert(2)">!<a href="https://example.com">网页</a><br><b>强</b><em>斜</em></p>
      <p><a href="jAvA&#115;cript:1">说明</a><a href="file:///a">路径</a>
      <img src="https://invalid.example/a.png" alt="外图"><img src="data:image/png;base64,AAA"></p>
      <p>![伪装](moliu-asset://assets/a.png)</p><ol start="7"><li>甲<ul><li>子</li></ul></li><li>乙</li></ol>`)
    const html = renderLayoutMarkdown(md, 'web').html
    const $ = load(html)
    expect(md).not.toMatch(/alert|onclick|javascript:|file:|data:|moliu-asset:|color:red/i)
    expect($('img,script,style')).toHaveLength(0)
    expect($('a').attr('href')).toBe('https://example.com')
    expect($('ol').attr('start')).toBe('7')
    expect($('ol > li > ul > li').text()).toContain('子')
    expect($('strong').text()).toBe('强')
    expect($('em').text()).toBe('斜')
    expect($('br').length).toBeGreaterThan(0)
  })

  it('拒绝解压后超限、异常 XML 声明和非法表格跨度', async () => {
    const file = await JSZip.loadAsync(await fixture())
    file.file('word/extra.xml', '<!DOCTYPE x [<!ENTITY fake "x">]><x/>')
    await expect(docxToMarkdown(await file.generateAsync({ type: 'nodebuffer' }))).rejects.toThrow('XML 声明')
    file.file('word/extra.xml', 'a'.repeat(8 * 1024 * 1024 + 1))
    await expect(docxToMarkdown(await file.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))).rejects.toThrow('解压后内容过大')
    expect(() => htmlToMarkdown('<table><tr><td colspan="9999999999">1</td></tr></table>')).toThrow('合并范围异常')
  })
})
