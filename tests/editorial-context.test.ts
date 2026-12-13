import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ArticleGenerator } from '../src/main/services/article-generator.js'
import { frameworkOptions, writingMaterials, writingOutline } from '../src/shared/editorial-context.js'

const dbs: AppDatabase[] = []
function db() {
  const database = new AppDatabase(':memory:')
  dbs.push(database)
  return database
}
afterEach(() => { for (const item of dbs.splice(0)) item.close() })

describe('编辑器来源与版本边界', () => {
  it('框架切换时只替换继承项，手选项仍保留，已删除项不进请求', () => {
    const available = new Set(['手选', '甲', '乙'])
    expect([...writingMaterials(['甲'], ['手选'], [], available)]).toEqual(['甲', '手选'])
    expect([...writingMaterials([], ['手选'], [], available)]).toEqual(['手选'])
    expect([...writingMaterials(['乙'], ['手选', '已删除'], ['乙'], available)]).toEqual(['手选'])
  })

  it('不静默丢弃手写补充，且转义 XML 分隔符', () => {
    const output = writingOutline('<框架>甲</框架>', '提醒 <乙>')
    expect(output).toContain('<框架>甲</框架>')
    expect(output).toContain('提醒 &lt;乙&gt;')
    expect(writingOutline(undefined, '手写')).toBe('<手动框架>\n手写\n</手动框架>')
  })

  it('半成品可保存，主进程拦住锁定和直接模型请求，完成并重锁后可用', async () => {
    const database = db()
    const partial = database.saveManualFramework({
      materialIds: [], manualTopic: '段落测试', status: 'draft',
      sections: [{ name: '标题', content: '如何避险' }, { name: '正文', content: '  ' }]
    })
    expect(() => database.setFrameworkLocked(partial.id, true)).toThrow('空章节')
    expect(() => database.saveFramework({ ...partial, id: undefined, status: 'locked' })).toThrow('空章节')
    const generator = new ArticleGenerator(database, {} as never, {} as never)
    await expect(generator.generate({ frameworkId: partial.id, manualOutline: '另有补充', materialIds: [],
      count: 1, providerId: 'test', model: 'test' })).rejects.toThrow('空章节')
    const full = database.saveManualFramework({ ...partial, sections: [{ name: '标题', content: '如何避险' }] })
    const locked = database.setFrameworkLocked(full.id, true)
    expect(locked.status).toBe('locked')
    const edited = database.saveManualFramework({ ...locked, sections: [{ name: '标题', content: '避险路线' }] })
    expect(edited.status).toBe('draft')
    expect(frameworkOptions([full, edited]).map(x => x.label)).toEqual(['如何避险', '避险路线'])
  })

  it('手动框架保留素材快照；失效的素材不能锁定为有效输入', () => {
    const database = db()
    const material = database.addManualMaterial({ title: '市政公告', summary: '场馆开放时间' })
    const frame = database.saveManualFramework({ materialIds: [material.id], manualTopic: '预约',
      status: 'draft', sections: [{ name: '标题', content: '预约要点' }] })
    expect(frame.references).toContainEqual(expect.objectContaining({ sourceType: 'material', sourceId: material.id }))
    expect(() => database.saveManualFramework({ ...frame, id: undefined, materialIds: ['missing'] })).toThrow('素材')
  })

  it('正文新版本不沿用旧版锁，未提交的本地暂存阻止锁定', () => {
    const database = db()
    const saved = database.saveArticle({ rawMarkdown: '# 初版', source: 'manual', status: 'locked', materialIds: [], manualOutline: '' })
    database.workflow.saveDraft({ articleId: saved.id, baseVersionId: saved.currentVersionId, content: '# 新版', expectedRevision: 0 })
    expect(() => database.setArticleLocked(saved.id, true)).toThrow('未保存修改')
    const changed = database.commitWorkDraft(saved.id, 1)
    expect(changed).toMatchObject({ status: 'draft', versionCount: 2, rawMarkdown: '# 新版' })
    expect(database.setArticleLocked(saved.id, true).status).toBe('locked')
  })
})
