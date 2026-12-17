import { dialog } from 'electron'
import { copyFile, mkdir, readFile, readdir, stat, writeFile, rename, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { basename, extname, join, resolve, sep } from 'node:path'
import type { LayoutPresetPackage, LocalFileResult } from '../../shared/contracts.js'
import type { AppDatabase } from '../database.js'
import { renderLayoutMarkdown } from './article-layout-service.js'
import { gooseIconBytes } from './layout-goose-icons.js'
import { renderLayoutLongImage, renderLayoutPages } from './layout-long-image.js'
import { xiaohongshuPackageBody } from './layout-xiaohongshu.js'
import { writePublishCardPackage } from './publish-card-export.js'
import { localAssetNames, replaceLocalAssets } from './local-assets.js'

export type ExportFormat = 'markdown' | 'html'

/**
 * 本地交付与数据安全：把文章导出成 Markdown / 自包含 HTML（图片转 data URI），
 * 以及整库备份（数据库快照 + 图片目录 + 校验清单）与恢复。
 * 渲染层可以显式传 targetDir，但只允许落在 userData 内，避免被诱导写任意路径。
 */
export class WorkspaceService {
  constructor(
    private readonly database: AppDatabase,
    private readonly dataPath: string
  ) {}

  private get imagesDir(): string {
    return join(this.dataPath, 'images')
  }

  /** 只允许 dataPath 内的目录，越界一律拒绝 */
  private insideData(candidate: string): string {
    const absolute = resolve(candidate)
    const root = resolve(this.dataPath)
    if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) {
      throw new Error('只能写入应用数据目录内的位置')
    }
    return absolute
  }

  async exportArticle(input: { articleId: string; format: ExportFormat; targetDir?: string }): Promise<LocalFileResult> {
    const article = this.database.getArticle(input.articleId)
    if (!article) throw new Error('文章不存在')
    this.database.workflow.assertSaved(article.id)
    const fileName = `${slug(articleTitle(article.rawMarkdown))}-V${article.versionCount}-${article.id.slice(0, 8)}.${input.format === 'html' ? 'html' : 'md'}`
    const directory = input.targetDir ? this.insideData(input.targetDir) : await this.pickDirectory([formatFilter('Markdown', ['md']), formatFilter('HTML', ['html'])])
    if (!directory) return { path: null }
    await mkdir(directory, { recursive: true })
    let body: string
    if (input.format === 'html') body = await this.embedImages(wrapDocument(articleTitle(article.rawMarkdown), renderLayoutMarkdown(article.rawMarkdown, 'web').html))
    else {
      const replacements = new Map<string, string>()
      const folder = `${fileName.slice(0, -3)}-assets`
      const names = localAssetNames(article.rawMarkdown)
      if (names.length) await mkdir(join(directory, folder), { recursive: true })
      for (const name of names) {
        const destination = `${randomUUID()}${extname(name)}`
        await copyFile(join(this.imagesDir, name), join(directory, folder, destination), constants.COPYFILE_EXCL)
        replacements.set(name, `./${encodeURIComponent(folder)}/${encodeURIComponent(destination)}`)
      }
      body = replaceLocalAssets(article.rawMarkdown, replacements)
    }
    const target = await this.writeUnique(directory, fileName, body)
    return { path: target }
  }

  private currentLayout(id: string) {
    const layout = this.database.getArticleLayout(id)
    if (!layout) throw new Error('排版稿不存在')
    this.database.workflow.assertCurrentSavedVersion(layout.articleId, layout.articleVersionId)
    return layout
  }

  /** 富文本排版稿另存为单个 HTML 文件（图片内嵌，离线可打开） */
  async exportLayout(input: { layoutId: string; targetDir?: string }): Promise<LocalFileResult> {
    const layout = this.currentLayout(input.layoutId)
    const fileName = `${slug(layout.title)}-排版稿-${layout.id.slice(0, 8)}.html`
    const directory = input.targetDir ? this.insideData(input.targetDir) : await this.pickDirectory([formatFilter('HTML', ['html'])])
    if (!directory) return { path: null }
    await mkdir(directory, { recursive: true })
    const mobileColumn = layout.platform === 'wechat' && layout.themeId === 'goose-paper'
    const body = await this.embedImages(wrapDocument(layout.title, layout.html, mobileColumn))
    this.currentLayout(layout.id)
    const target = await this.writeUnique(directory, fileName, body)
    return { path: target }
  }

  /** 只导出所选排版快照。分页是显式选项，不改变原有单张长图的返回值。 */
  async exportLayoutLongImage(input: {
    layoutId: string; targetDir?: string; mode?: 'long' | 'pages'
  }): Promise<LocalFileResult & { pageCount?: number }> {
    const layout = this.currentLayout(input.layoutId)
    if (input.mode === 'pages' && layout.platform !== 'xiaohongshu') throw new Error('请先选择小红书排版稿，再导出分页图')
    if (input.mode === 'pages' && layout.html.startsWith('<article class="mly-body"><h1 class="mly-title">')) {
      // 旧版快照只有含标题、图片占位符的纯文本，不能从当前文章覆盖旧稿或假装图片齐全。
      throw new Error('旧版小红书稿未保留完整图文，请重新排版后再导出分页图')
    }
    const directory = input.targetDir ? this.insideData(input.targetDir) : await this.pickDirectory([formatFilter('PNG 图片', ['png'])])
    if (!directory) return { path: null }
    if (input.mode === 'pages') {
      const body = xiaohongshuPackageBody(layout.title, layout.plainText)
      // 同发布管理的卡片组容量对齐，避免再导入时静默截掉文案。
      if (layout.title.length > 64 || body.length > 4_000) throw new Error('图文包标题最多 64 字，正文最多 4000 字，请缩短标题或拆分正文')
      const images = await renderLayoutPages(layout.html)
      await mkdir(directory, { recursive: true })
      this.currentLayout(layout.id)
      const path = await writePublishCardPackage(directory, { title: layout.title, body, topics: '', digest: '', images })
      return { path, pageCount: images.length }
    }
    const png = await renderLayoutLongImage(layout.html)
    const fileName = `${slug(layout.title)}-长图-${layout.id.slice(0, 8)}.png`
    await mkdir(directory, { recursive: true })
    this.currentLayout(layout.id)
    const target = await this.writeUnique(directory, fileName, png)
    return { path: target }
  }

  /** 导出可移植的结构化版式包，不包含本机图片路径或账号凭证。 */
  async exportLayoutPreset(input: LayoutPresetPackage): Promise<LocalFileResult> {
    const result = await dialog.showSaveDialog({
      title: '导出公众号版式包',
      defaultPath: '公众号固定版式.moliu-layout.json',
      filters: [formatFilter('墨流版式包', ['json'])]
    })
    if (result.canceled || !result.filePath) return { path: null }
    await writeFile(result.filePath, JSON.stringify(input, null, 2), 'utf8')
    return { path: result.filePath }
  }

  /** 读取用户选定的版式 JSON；结构与主题合法性由 IPC schema 再校验。 */
  async importLayoutPreset(): Promise<unknown | null> {
    const result = await dialog.showOpenDialog({
      title: '导入公众号版式包',
      buttonLabel: '选择版式包',
      properties: ['openFile'],
      filters: [formatFilter('墨流版式包', ['json'])]
    })
    if (result.canceled || !result.filePaths[0]) return null
    const filePath = result.filePaths[0]
    if ((await stat(filePath)).size > 1024 * 1024) throw new Error('版式包不能超过 1 MB')
    try {
      return JSON.parse(await readFile(filePath, 'utf8')) as unknown
    } catch {
      throw new Error('版式包不是有效的 JSON 文件')
    }
  }

  async createBackup(input?: { targetDir?: string }): Promise<{ path: string; checksum: string }> {
    // 文件夹名用本地时间：用户看到的备份时刻应与自己的时钟一致（manifest.createdAt 仍存 ISO 供程序读取）
    const now = new Date()
    const pad = (value: number): string => String(value).padStart(2, '0')
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
    // 默认直接落到 userData/backups：一键备份不需要选路径，且与 listBackupBundles/恢复同处一地
    const parent = input?.targetDir ? this.insideData(input.targetDir) : join(this.dataPath, 'backups')
    if (!parent) throw new Error('未选择备份位置')
    const bundle = join(parent, `moliu-backup-${stamp}-${randomUUID().slice(0, 8)}`)
    await mkdir(bundle, { recursive: true })
    this.database.backupTo(join(bundle, 'moliu.db'))
    const imageCount = await this.copyImages(join(bundle, 'images'))
    const snapshot = new DatabaseSync(join(bundle, 'moliu.db'), { readOnly: true })
    try {
      const files = snapshot.prepare('SELECT DISTINCT file_name FROM visual_assets').all() as Array<{ file_name: string }>
      for (const { file_name } of files) {
        if (file_name !== basename(file_name)) throw new Error('备份中的图片名称无效')
        try { await stat(join(bundle, 'images', file_name)) }
        catch { throw new Error(`备份缺少图片“${file_name}”，请先修复素材后重试`) }
      }
    } finally { snapshot.close() }
    const checksum = await sha256(join(bundle, 'moliu.db'))
    await writeFile(join(bundle, 'manifest.json'), JSON.stringify({
      app: 'moliu',
      formatVersion: 2,
      createdAt: new Date().toISOString(),
      database: 'moliu.db',
      checksum,
      images: imageCount,
      imageChecksums: await this.imageChecksums(join(bundle, 'images')),
      counts: {
        articles: this.database.workflow.listSummaries({ limit: 1 }).total,
        materials: this.database.listMaterials().length,
        accounts: this.database.listAccounts().length
      }
    }, null, 2), 'utf8')
    return { path: bundle, checksum }
  }

  /** 外部路径只来自系统选择框；跨机器默认不携带本机加密凭证。 */
  async exportPortableBackup(): Promise<LocalFileResult> {
    const directory = await this.pickDirectory()
    if (!directory) return { path: null }
    const backup = await this.createBackup()
    const bundle = join(directory, `${basename(backup.path)}-portable`)
    const sanitized = this.insideData(join(backup.path, 'portable.db'))
    await copyFile(join(backup.path, 'moliu.db'), sanitized, constants.COPYFILE_EXCL)
    const portable = new DatabaseSync(sanitized)
    try {
      portable.exec('PRAGMA secure_delete=ON; BEGIN; DELETE FROM provider_secrets; DELETE FROM search_service_secrets; DELETE FROM publish_channel_secrets; DELETE FROM weibo_sessions; DELETE FROM wechat_asset_uploads; DELETE FROM channel_verification; UPDATE providers SET last_test_status=NULL,last_test_at=NULL; COMMIT;')
      portable.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)')
    } finally { portable.close() }
    const pending = `${bundle}.partial`
    await mkdir(pending)
    await copyFile(sanitized, join(pending, 'moliu.db'), constants.COPYFILE_EXCL)
    await this.copyImages(join(pending, 'images'), join(backup.path, 'images'))
    const manifest = JSON.parse(await readFile(join(backup.path, 'manifest.json'), 'utf8'))
    manifest.checksum = await sha256(join(pending, 'moliu.db'))
    manifest.credentialsIncluded = false
    manifest.schemaVersion = 2
    manifest.imageChecksums = await this.imageChecksums(join(pending, 'images'))
    await writeFile(join(pending, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
    await rename(pending, bundle)
    await rm(sanitized, { force: true })
    return { path: bundle }
  }

  /** 外部备份先复制、校验到本机；界面展示摘要并确认后才覆盖当前数据。 */
  async selectPortableBackup(): Promise<{ bundleDir: string; summary: string } | null> {
    const result = await dialog.showOpenDialog({ title: '选择包含 manifest.json 的备份目录', properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0]) return null
    const source = resolve(result.filePaths[0])
    const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'))
    if (manifest.app !== 'moliu' || manifest.formatVersion !== 2 || !manifest.imageChecksums || typeof manifest.checksum !== 'string') throw new Error('不支持的备份格式')
    if (await sha256(join(source, 'moliu.db')) !== manifest.checksum || !this.database.isDatabaseFile(join(source, 'moliu.db'))) throw new Error('数据库校验失败或版本高于当前应用，已停止导入')
    const stage = this.insideData(join(this.dataPath, 'backups', `moliu-backup-import-${randomUUID()}`))
    await mkdir(join(stage, 'images'), { recursive: true })
    try {
      await copyFile(join(source, 'moliu.db'), join(stage, 'moliu.db'))
      for (const [name, expected] of Object.entries(manifest.imageChecksums)) {
        if (name !== basename(name) || !/\.(png|jpe?g|webp|gif)$/i.test(name) || typeof expected !== 'string') throw new Error('备份图片清单无效')
        const file = join(source, 'images', name)
        if (await sha256(file) !== expected) throw new Error(`图片“${name}”校验失败`)
        await copyFile(file, join(stage, 'images', name))
      }
      await writeFile(join(stage, 'manifest.json'), JSON.stringify(manifest), 'utf8')
      return { bundleDir: stage, summary: `${manifest.createdAt ?? '未知时间'} · ${manifest.counts?.articles ?? '?'} 篇文章 · ${manifest.counts?.materials ?? '?'} 条素材 · ${Object.keys(manifest.imageChecksums).length} 张图片。${manifest.credentialsIncluded === false ? '不含密钥，恢复后需重新配置连接。' : '含本机加密凭证，换电脑后需重新配置连接。'}` }
    } catch (error) { await rm(this.insideData(stage), { recursive: true, force: true }); throw error }
  }

  /** Read-only integrity check; this does not restore or modify user data. */
  async inspectBackup(input: { bundleDir: string }): Promise<{ createdAt?: string; articles?: number; images: number; credentialsIncluded: boolean }> {
    const bundle = this.insideData(input.bundleDir)
    const manifest = JSON.parse(await readFile(join(bundle, 'manifest.json'), 'utf8')) as { app?: string; formatVersion?: number; createdAt?: string; checksum?: string; imageChecksums?: Record<string, string>; credentialsIncluded?: boolean; counts?: { articles?: number } }
    if (manifest.app !== 'moliu' || manifest.formatVersion !== 2 || typeof manifest.checksum !== 'string' || !manifest.imageChecksums || typeof manifest.imageChecksums !== 'object' || Array.isArray(manifest.imageChecksums)) throw new Error('备份清单不完整或格式不支持')
    const dbFile = join(bundle, 'moliu.db')
    if (await sha256(dbFile) !== manifest.checksum || !this.database.isDatabaseFile(dbFile)) throw new Error('备份数据库校验失败或版本不兼容')
    for (const [name, expected] of Object.entries(manifest.imageChecksums)) {
      if (name !== basename(name) || !/\.(png|jpe?g|webp|gif)$/i.test(name) || typeof expected !== 'string') throw new Error('备份图片清单无效')
      if (await sha256(join(bundle, 'images', name)) !== expected) throw new Error(`备份图片“${name}”校验失败`)
    }
    return { createdAt: manifest.createdAt, articles: manifest.counts?.articles, images: Object.keys(manifest.imageChecksums).length, credentialsIncluded: manifest.credentialsIncluded !== false }
  }

  /** 从备份目录恢复整库与图片；恢复前数据库层会自动留存 pre-restore 副本 */
  async restoreBackup(input: { bundleDir: string }): Promise<{ restoredImages: number }> {
    const bundle = this.insideData(input.bundleDir)
    const manifestFile = join(bundle, 'manifest.json')
    let expectedChecksum: string | undefined
    let imageChecksums: Record<string, string> = {}
    try {
      const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as { app?: string; checksum?: string; imageChecksums?: Record<string, string> }
      if (manifest.app !== 'moliu' || !manifest.checksum || !manifest.imageChecksums) throw new Error('备份清单不完整')
      expectedChecksum = manifest.checksum
      imageChecksums = manifest.imageChecksums
    } catch {
      throw new Error('备份缺少 manifest.json，无法确认完整性')
    }
    const dbFile = join(bundle, 'moliu.db')
    const checksum = await sha256(dbFile)
    if (expectedChecksum && expectedChecksum !== checksum) throw new Error('备份文件校验不一致，可能已损坏，已停止恢复')
    if (!this.database.isDatabaseFile(dbFile)) throw new Error('备份中的 moliu.db 不是本应用的数据库')
    this.database.assertRestorePreservesDeliveries(dbFile)
    const stagedImages = join(this.dataPath, `images-restore-${randomUUID()}`)
    const rollbackImages = join(this.dataPath, `images-pre-restore-${randomUUID()}`)
    await mkdir(stagedImages)
    let movedOriginal = false
    let installedNew = false
    try {
      for (const [file, expected] of Object.entries(imageChecksums)) {
        if (file !== basename(file) || !/\.(png|jpe?g|webp|gif)$/i.test(file)) throw new Error('备份图片文件名无效')
        const source = join(bundle, 'images', file)
        if (await sha256(source) !== expected) throw new Error(`备份图片“${file}”校验不一致`)
        await copyFile(source, join(stagedImages, file))
      }
      try { await rename(this.imagesDir, rollbackImages); movedOriginal = true }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      await rename(stagedImages, this.imagesDir)
      installedNew = true
      this.database.restoreFrom(dbFile)
      return { restoredImages: Object.keys(imageChecksums).length }
    } catch (error) {
      if (installedNew) await rm(this.imagesDir, { recursive: true, force: true })
      if (movedOriginal) await rename(rollbackImages, this.imagesDir)
      throw error
    } finally { await rm(stagedImages, { recursive: true, force: true }) }
  }

  private async copyImages(target: string, source = this.imagesDir): Promise<number> {
    let files: string[] = []
    try {
      files = await readdir(source)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw error
    }
    if (!files.length) return 0
    await mkdir(target, { recursive: true })
    for (const file of files) await copyFile(join(source, file), join(target, file))
    return files.length
  }

  private async imageChecksums(directory: string): Promise<Record<string, string>> {
    const result: Record<string, string> = {}
    const files = await readdir(directory).catch(() => [] as string[])
    for (const file of files) result[file] = await sha256(join(directory, file))
    return result
  }

  /** body 支持 string（文本导出）与 Buffer（二进制导出，如长图 PNG）；encoding 仅对文本生效 */
  private async writeUnique(directory: string, fileName: string, body: string | Buffer, encoding: 'utf8' = 'utf8'): Promise<string> {
    const ext = extname(fileName)
    for (let suffix = 0; suffix < 1000; suffix += 1) {
      const target = join(directory, suffix ? `${fileName.slice(0, -ext.length)}-${suffix}${ext}` : fileName)
      try { await writeFile(target, body, typeof body === 'string' ? { encoding, flag: 'wx' } : { flag: 'wx' }); return target }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    }
    throw new Error('该目录中同名导出过多，请选择其他位置')
  }

  /** 把 moliu-asset://assets/x.png 换成 data URI，导出的文件脱离应用也能看图 */
  private async embedImages(html: string): Promise<string> {
    const names = localAssetNames(html)
    const table = new Map<string, string>()
    for (const name of names) {
      try {
        const bytes = gooseIconBytes(name) ?? await readFile(join(this.imagesDir, name))
        table.set(name, `data:${mimeOf(name)};base64,${bytes.toString('base64')}`)
      } catch { throw new Error(`图片“${name}”已丢失，请重新导入后导出`) }
    }
    return replaceLocalAssets(html, table)
  }

  private async pickDirectory(filters?: Electron.FileFilter[]): Promise<string | null> {
    const result = await dialog.showOpenDialog({
      title: '选择保存位置',
      buttonLabel: filters ? '保存到这里' : '备份到这里',
      properties: ['openDirectory', 'createDirectory'],
      ...(filters ? { filters } : {})
    })
    if (result.canceled || !result.filePaths[0]) return null
    return resolve(result.filePaths[0])
  }

  /**
   * 备份清单：默认扫描 userData/backups，同时覆盖 userData 根与一级子目录里的
   * 备份包——createBackup 允许自定义 targetDir，写入位置必须与列表位置一致，
   * 否则自定义位置的备份在备份页看不到、也无法从界面恢复。
   */
  async listBackupBundles(): Promise<string[]> {
    const bundles: string[] = []
    try {
      const topLevel = await readdir(this.dataPath, { withFileTypes: true })
      for (const entry of topLevel) {
        if (!entry.isDirectory()) continue
        const layer = join(this.dataPath, entry.name)
        if (entry.name.startsWith('moliu-backup-')) {
          bundles.push(layer)
          continue
        }
        try {
          const nested = await readdir(layer, { withFileTypes: true })
          for (const nestedEntry of nested) {
            if (nestedEntry.isDirectory() && nestedEntry.name.startsWith('moliu-backup-')) {
              bundles.push(join(layer, nestedEntry.name))
            }
          }
        } catch {
          // 单个子目录读不了不影响其余位置的扫描
        }
      }
    } catch {
      return []
    }
    return bundles.sort().reverse()
  }
}

/** 仅改变独立 HTML 的阅读外壳；不改动存档、复制到公众号或推送用的正文片段。 */
function wrapDocument(title: string, body: string, mobileColumn = false): string {
  const viewport = mobileColumn ? '<meta name="viewport" content="width=device-width, initial-scale=1">' : ''
  const shell = mobileColumn ? ' style="margin:0 auto;max-width:390px;overflow-wrap:anywhere;display:flow-root"' : ''
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">${viewport}<title>${escapeHtml(title)}</title></head><body${shell}>${body}</body></html>`
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function articleTitle(markdown: string): string {
  return markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() || '未命名文章'
}

function slug(value: string): string {
  const clean = value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '') || '未命名文章'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean) ? `文章-${clean}` : clean
}

function mimeOf(name: string): string {
  const ext = extname(name).toLowerCase()
  if (ext === '.jpg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  return 'image/png'
}

async function sha256(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

function formatFilter(name: string, extensions: string[]): Electron.FileFilter { return { name, extensions } }
