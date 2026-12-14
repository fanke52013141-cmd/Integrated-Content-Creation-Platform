import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AppDatabase } from '../src/main/database.js'
import { WorkspaceService } from '../src/main/services/workspace-service.js'
import { renderLayoutLongImage, renderLayoutPages } from '../src/main/services/layout-long-image.js'
import { renderXiaohongshuLayout, xiaohongshuPackageBody } from '../src/main/services/layout-xiaohongshu.js'

vi.mock('electron', () => ({ dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) } }))
vi.mock('../src/main/services/layout-long-image.js', () => ({ renderLayoutLongImage: vi.fn(), renderLayoutPages: vi.fn() }))

const layout = renderXiaohongshuLayout(
  '考试 & 资格', '<p>报名材料</p><p><span class="mly-image-block"><img src="moliu-asset://assets/a.png"><span class="mly-image-caption">流程图</span></span></p>',
  '报名材料\n\n[图：流程图]', 'editorial'
)

describe('小红书正文与图文快照', () => {
  it('单独渲染标题和图片，不把带标题、图片占位符的复制文本再次塞入图文', () => {
    expect(layout.html.match(/考试 &amp; 资格/g)).toHaveLength(1)
    expect(layout.html).not.toContain('[图：')
    expect(layout.html).toContain('src="moliu-asset://assets/a.png"')
    expect(layout.html).toMatch(/class="mly-image-caption"[^>]*style="[^"]*display: block/)
    expect(layout.plainText).toBe('✨ 考试 & 资格\n\n报名材料\n\n[图：流程图]')
    expect(xiaohongshuPackageBody(layout.title, layout.plainText)).toBe('报名材料\n\n[图：流程图]')
  })

  it('列表开头也保留精确标题；不把含有相近字样的用户正文当作标题删除', () => {
    const result = renderXiaohongshuLayout('$& <活动>', '<ul><li>第一项</li></ul>', '· 第一项', 'modern')
    expect(result.plainText).toBe('✨ $& <活动>\n\n　 · 第一项')
    expect(result.html).not.toContain('<活动>')
    expect(xiaohongshuPackageBody('标题', '✨ 标题下一行')).toBe('✨ 标题下一行')
  })
})

describe('排版稿图片交付（实际 Electron 截图见 smoke-layout-images）', () => {
  let root: string
  let db: AppDatabase
  let workspace: WorkspaceService

  function save(platform: 'xiaohongshu' | 'wechat', html = layout.html, plainText = layout.plainText): string {
    const article = db.saveArticle({ materialIds: [], manualOutline: '', status: 'locked', source: 'manual', rawMarkdown: '# 稿件\n\n原文' })
    return db.saveArticleLayout({
      articleId: article.id, articleVersionId: article.currentVersionId, articleStatusSnapshot: 'locked',
      platform, title: layout.title, html, plainText
    }).id
  }

  beforeEach(async () => {
    vi.resetAllMocks()
    root = await mkdtemp(join(tmpdir(), 'moliu-layout-image-'))
    db = new AppDatabase(':memory:')
    workspace = new WorkspaceService(db, root)
    vi.mocked(renderLayoutLongImage).mockResolvedValue(Buffer.from('single'))
    vi.mocked(renderLayoutPages).mockResolvedValue([
      { fileName: '01.png', data: Buffer.from('first') },
      { fileName: '02.png', data: Buffer.from('last') }
    ])
  })

  afterEach(async () => {
    db.close()
    await rm(root, { recursive: true, force: true })
  })

  it('不传模式仍导出一张 PNG，重复导出不覆盖同名文件', async () => {
    const input = { layoutId: save('xiaohongshu'), targetDir: root }
    const a = await workspace.exportLayoutLongImage(input)
    const b = await workspace.exportLayoutLongImage(input)
    expect(a.path).toMatch(/\.png$/)
    expect(a.pageCount).toBeUndefined()
    expect(a.path).not.toBe(b.path)
    expect(await readFile(a.path!, 'utf8')).toBe('single')
    expect(renderLayoutLongImage).toHaveBeenCalledWith(layout.html)
    expect(renderLayoutPages).not.toHaveBeenCalled()
  })

  it('旧正文的 HTML、长图和分页图不能交付；渲染期间发生版本变化也不能写出旧稿', async () => {
    const input = { layoutId: save('xiaohongshu'), targetDir: root }
    const article = db.getArticle(db.getArticleLayout(input.layoutId)!.articleId)!
    vi.mocked(renderLayoutPages).mockImplementationOnce(async () => {
      db.saveArticle({ ...article, source: 'manual', rawMarkdown: '# 新版本\n\n新正文。' })
      return [{ fileName: '01.png', data: Buffer.from('old') }]
    })
    await expect(workspace.exportLayoutLongImage({ ...input, mode: 'pages' })).rejects.toThrow('新版本')
    await expect(workspace.exportLayoutLongImage(input)).rejects.toThrow('新版本')
    await expect(workspace.exportLayoutLongImage({ ...input, mode: 'pages' })).rejects.toThrow('新版本')
    await expect(workspace.exportLayout(input)).rejects.toThrow('新版本')
    expect(renderLayoutPages).toHaveBeenCalledTimes(1)
    expect(renderLayoutLongImage).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('同一快照并行导出时，完整发布包不重名，清单中的标题、正文与图片顺序可回导', async () => {
    const input = { layoutId: save('xiaohongshu'), targetDir: root, mode: 'pages' } as const
    const exports = await Promise.all([1, 2, 3].map(() => workspace.exportLayoutLongImage(input)))
    expect(new Set(exports.map(item => item.path)).size).toBe(3)
    expect(await readdir(root)).toHaveLength(3)
    expect(renderLayoutPages).toHaveBeenCalledWith(layout.html)
    for (const item of exports) {
      expect(item.pageCount).toBe(2)
      const directory = item.path!
      expect(JSON.parse(await readFile(join(directory, '发布信息.json'), 'utf8'))).toMatchObject({
        schemaVersion: 1, title: layout.title, body: '报名材料\n\n[图：流程图]', images: ['01.png', '02.png']
      })
      expect(await readFile(join(directory, '02.png'), 'utf8')).toBe('last')
      expect((await readFile(join(directory, '发布文案.txt'), 'utf8')).match(/考试 & 资格/g)).toHaveLength(1)
    }
  })

  it('取消、越界、非小红书、旧占位稿与过长文案都不截屏、不落盘', async () => {
    const input = { layoutId: save('xiaohongshu'), mode: 'pages' } as const
    await expect(workspace.exportLayoutLongImage(input)).resolves.toEqual({ path: null })
    await expect(workspace.exportLayoutLongImage({ ...input, targetDir: tmpdir() })).rejects.toThrow('数据目录')
    const exportId = (layoutId: string) => workspace.exportLayoutLongImage({ ...input, layoutId, targetDir: root })
    await expect(exportId(save('wechat'))).rejects.toThrow('小红书')
    await expect(exportId(save('xiaohongshu', '<article class="mly-body"><h1 class="mly-title">标题</h1><p>✨ 标题<br><br>[图：插图]</p></article>'))).rejects.toThrow('重新排版')
    await expect(exportId(save('xiaohongshu', layout.html, '文'.repeat(4001)))).rejects.toThrow('4000')
    expect(renderLayoutPages).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('截图失败不留下半包，重试不删除已有交付', async () => {
    const input = { layoutId: save('xiaohongshu'), targetDir: root, mode: 'pages' } as const
    const good = await workspace.exportLayoutLongImage(input)
    vi.mocked(renderLayoutPages).mockRejectedValueOnce(new Error('第二页无法截图'))
    await expect(workspace.exportLayoutLongImage(input)).rejects.toThrow('第二页')
    expect(await readdir(root)).toHaveLength(1)
    expect(await readFile(join(good.path!, '01.png'), 'utf8')).toBe('first')
  })
})
