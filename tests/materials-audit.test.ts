import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { savableResults } from '../src/shared/material-results.js'
import type { MaterialSearchWebResult } from '../src/shared/contracts.js'

describe('素材库：手动编辑和可入库计数', () => {
  it('原位更新手动文字，不改变原选题、创建时间、ID 和下游已有文章', () => {
    const db = new AppDatabase(':memory:')
    try {
      const topic = db.saveTopic({ seedKeyword: '调查', fields: { '选题主题': '调查' }, accountIds: [], relatedHotIds: [], status: 'draft', source: 'manual' })
      const original = db.addManualMaterial({ title: '初稿', summary: '初版摘录', sourceNote: '原说明', relatedTopicId: topic.id })
      const article = db.saveArticle({ materialIds: [original.id], manualOutline: '采访', source: 'manual', rawMarkdown: '# 已成稿\n正文不变', status: 'draft' })
      const updated = db.updateManualMaterial(original.id, { title: '  采访  ', summary: '  新版摘录  ', sourceUrl: 'https://example.com/article', relatedTopicId: topic.id })
      expect(db.listMaterials()).toHaveLength(1)
      expect(updated).toMatchObject({
        id: original.id, createdAt: original.createdAt, title: '采访', summary: '新版摘录',
        relatedTopicId: topic.id, sourceUrl: 'https://example.com/article', sourceNote: undefined
      })
      expect(db.getArticle(article.id)).toMatchObject({ currentVersionId: article.currentVersionId, materialIds: [updated.id], rawMarkdown: article.rawMarkdown })
      expect(db.materialUsage()[updated.id]).toEqual([{ id: article.id, title: '已成稿' }])
    } finally { db.close() }
  })

  it('拒绝改动搜索快照、已抓取的网页全文、上传文件与已删除的记录', () => {
    const db = new AppDatabase(':memory:')
    try {
      const text = { title: '旧标题', summary: '旧内容' }
      const snapshot = db.addSearchMaterial({ ...text, kind: 'web', origin: 'doubao_web', externalId: 'one' }).material
      const picture = db.addSearchMaterial({ ...text, kind: 'image', origin: 'doubao_image', externalId: 'two' }).material
      const doc = db.materials.addFile({ fileName: '摘录.txt', formatNote: 'TXT', content: '旧内容' })
      const clip = db.addManualMaterial(text)
      db.workflow.saveDocument(clip.id, 'v1', '网页全文原文')
      const removed = db.addManualMaterial(text)
      db.removeMaterial(removed.id)
      for (const item of [snapshot, picture, clip, doc, removed]) {
        expect(() => db.updateManualMaterial(item.id, { title: '新标题', summary: '新内容' })).toThrow('不是可编辑的手动文字')
      }
      expect(db.listMaterials().find(item => item.id === clip.id)?.hasDocument).toBe(true)
      expect(db.workflow.getDocument(clip.id)?.content).toBe('网页全文原文')
      expect(db.listMaterials().map(item => item.summary)).toEqual(Array(4).fill('旧内容'))
    } finally { db.close() }
  })

  it('批量计数排除已保存、重复和无摘要网页，最多取十条；图片单独计数', () => {
    const web = (id: string, summary = '可用摘要'): MaterialSearchWebResult =>
      ({ id, title: '参考', snippet: '片段', summary, sourceUrl: 'https://example.com/' + id })
    const query = { type: 'web' as const, query: '主题', latencyMs: 1 }
    const saved = new Set(['doubao_web:a'])
    expect(savableResults(undefined, saved)).toEqual([])
    expect(savableResults({ ...query, results: [] }, saved)).toEqual([])
    expect(savableResults({ ...query, results: [web('a'), web('b', ' '), web('c'), web('c')] }, saved)).toEqual([web('c')])
    expect(savableResults({ ...query, results: Array.from({ length: 20 }, (_, i) => web(String(i))) }, saved)).toHaveLength(10)
    const img = { id: 'a', title: '图片', sourceUrl: 'https://example.com', imageUrl: 'https://example.com/demo.png' }
    expect(savableResults({ ...query, type: 'image', results: [img] }, saved)).toEqual([img])
  })
})
