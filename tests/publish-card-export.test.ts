import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog }))

import { exportPublishCardPackage } from '../src/main/services/publish-card-export.js'

const roots: string[] = []

afterEach(() => {
  vi.clearAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('exportPublishCardPackage', () => {
  it('writes numbered images and copy-ready fields into one package', async () => {
    const root = mkdtempSync(join(tmpdir(), 'moliu-card-export-'))
    roots.push(root)
    dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [root] })

    const exported = await exportPublishCardPackage({
      title: 'AI 总结的出处',
      body: '把结论对应回原文。',
      topics: '#AI #效率',
      digest: '图片消息摘要',
      images: [
        { fileName: 'cover.png', data: Buffer.from('first') },
        { fileName: 'step.jpeg', data: Buffer.from('second') }
      ]
    })

    expect(exported).not.toBeNull()
    expect(readdirSync(exported!).sort()).toEqual(['01.png', '02.jpg', '发布信息.json', '发布文案.txt'].sort())
    expect(readFileSync(join(exported!, '01.png'), 'utf8')).toBe('first')
    expect(readFileSync(join(exported!, '发布文案.txt'), 'utf8')).toContain('标题\nAI 总结的出处')
    expect(JSON.parse(readFileSync(join(exported!, '发布信息.json'), 'utf8'))).toMatchObject({
      schemaVersion: 1,
      images: ['01.png', '02.jpg'],
      topics: '#AI #效率'
    })
  })

  it('returns null without creating a package after user cancellation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'moliu-card-export-'))
    roots.push(root)
    dialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })

    await expect(exportPublishCardPackage({
      title: '取消', body: '', topics: '', digest: '', images: [{ fileName: 'one.png', data: Buffer.from('x') }]
    })).resolves.toBeNull()

    expect(readdirSync(root)).toEqual([])
  })

  it('cleans up its temporary directory when an image is invalid', async () => {
    const root = mkdtempSync(join(tmpdir(), 'moliu-card-export-'))
    roots.push(root)
    dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [root] })

    await expect(exportPublishCardPackage({
      title: '导出失败', body: '', topics: '', digest: '',
      images: [{ fileName: 'one.png', data: Buffer.alloc(0) }]
    })).rejects.toThrow('第 1 张图片为空')

    expect(readdirSync(root)).toEqual([])
  })
})
