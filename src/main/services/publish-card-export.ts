import { randomUUID } from 'node:crypto'
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { dialog } from 'electron'

export interface PublishCardExportImage {
  fileName: string
  data: Buffer
}

export interface PublishCardExportInput {
  title: string
  body: string
  topics: string
  digest: string
  images: PublishCardExportImage[]
}

/**
 * 将可直接交付的图片、文案和机器可读清单放进同一个目录。
 *
 * 目录先写入一个同级临时目录，所有文件成功后才改名为最终目录。这样导出
 * 被中断时不会留下看似完整的发布包，也不会覆盖用户之前导出的内容。
 */
export async function exportPublishCardPackage(input: PublishCardExportInput): Promise<string | null> {
  if (!input.images.length) throw new Error('请至少选择 1 张图片后再导出')
  const result = await dialog.showOpenDialog({
    title: '选择图文发布包保存位置',
    buttonLabel: '导出到这里',
    properties: ['openDirectory', 'createDirectory']
  })
  if (result.canceled || !result.filePaths[0]) return null

  return writePublishCardPackage(resolve(result.filePaths[0]), input)
}

/** 仅供主进程使用：directory 来自系统选目录框或受限的工作区目录。 */
export async function writePublishCardPackage(directory: string, input: PublishCardExportInput): Promise<string> {
  if (!input.images.length) throw new Error('请至少选择 1 张图片后再导出')
  const timestamp = formatTimestamp(new Date())
  const title = safeName(input.title) || '未命名图文'
  const temporaryDirectory = join(directory, '.心流-图文发布包-' + randomUUID())
  await mkdir(temporaryDirectory, { recursive: false })

  try {
    const imageNames = await writeImages(temporaryDirectory, input.images)
    const contents = renderCopyText(input)
    await writeFile(join(temporaryDirectory, '发布文案.txt'), contents, { encoding: 'utf8', flag: 'wx' })
    await writeFile(join(temporaryDirectory, '发布信息.json'), JSON.stringify({
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      title: input.title.trim(),
      body: input.body.trim(),
      topics: input.topics.trim(),
      digest: input.digest.trim(),
      images: imageNames
    }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
    return await finishPackage(temporaryDirectory, directory, '心流-图文发布包-' + title + '-' + timestamp)
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

async function writeImages(directory: string, images: PublishCardExportImage[]): Promise<string[]> {
  const names: string[] = []
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index]
    if (!Buffer.isBuffer(image.data) || !image.data.length) throw new Error('第 ' + (index + 1) + ' 张图片为空，无法导出')
    const extension = safeExtension(image.fileName)
    const name = String(index + 1).padStart(2, '0') + extension
    await writeFile(join(directory, name), image.data, { flag: 'wx' })
    names.push(name)
  }
  return names
}

function renderCopyText(input: PublishCardExportInput): string {
  const sections = [
    '标题\n' + input.title.trim(),
    '正文\n' + input.body.trim(),
    '话题\n' + input.topics.trim(),
    '小绿书摘要\n' + input.digest.trim()
  ].filter(section => !section.endsWith('\n'))
  return sections.join('\n\n') + '\n'
}

/** 仅在包完整后生成独立随机名，避免同秒并发争用同一目录；不再 mkdir 后递归删除试探目录。 */
async function finishPackage(temporary: string, parent: string, base: string): Promise<string> {
  const candidate = join(parent, base + '-' + randomUUID().replaceAll('-', ''))
  try {
    await lstat(candidate)
    throw new Error('存在同名图文发布包，请重新导出')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await rename(temporary, candidate)
  return candidate
}

function safeName(value: string): string {
  return value.trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .slice(0, 60)
}

function safeExtension(fileName: string): string {
  const extension = fileName.match(/\.(png|jpe?g|webp)$/i)?.[0]?.toLowerCase()
  return extension === '.jpeg' ? '.jpg' : extension ?? '.png'
}

function formatTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return String(date.getFullYear()) + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
}
