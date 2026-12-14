import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { AccountLayoutTemplate, LayoutStyleConfig, SaveAccountLayoutTemplateInput } from '../../shared/contracts.js'
import { LAYOUT_ENGINE, styleForReflow } from '../../shared/layout-config.js'

interface TemplateRow {
  id: string
  profile_id: string
  name: string
  theme_id: string
  custom_css: string
  style_config_json: string
  style_engine: string
  revision: number
  updated_at: string
}

function mapTemplate(row: TemplateRow): AccountLayoutTemplate {
  return {
    id: row.id, accountId: row.profile_id, name: row.name, themeId: row.theme_id,
    customCss: row.custom_css || undefined, styleConfig: styleForReflow(JSON.parse(row.style_config_json) as LayoutStyleConfig, row.style_engine, 'wechat'),
    revision: row.revision, updatedAt: row.updated_at
  }
}

export class AccountLayoutTemplateRepository {
  constructor(private readonly db: DatabaseSync, private readonly transact: <T>(operation: () => T) => T) {}

  listCollections(articleId: string, accountId: string) {
    const collections = this.db.prepare('SELECT id, name, template_id AS templateId FROM layout_collections WHERE profile_id=? ORDER BY name').all(accountId) as unknown as import('../../shared/contracts.js').LayoutCollection[]
    const row = this.db.prepare('SELECT collection_id FROM article_layout_collections WHERE article_id=?').get(articleId)
    return { collections, selectedId: collections.find(item => item.id === row?.collection_id)?.id ?? null }
  }

  saveCollection(accountId: string, name: string, templateId: string | null, collectionId?: string) {
    const id = collectionId ?? randomUUID()
    return this.transact(() => {
      if (templateId && !this.db.prepare('SELECT 1 FROM account_layout_templates WHERE id=? AND profile_id=?').get(templateId, accountId)) {
        throw new Error('模板不属于此账号')
      }
      if (this.db.prepare('SELECT 1 FROM layout_collections WHERE profile_id=? AND name=? AND id<>?').get(accountId, name, id)) throw new Error('此账号已有同名合集')
      if (collectionId) {
        if (!this.db.prepare('UPDATE layout_collections SET name=?, template_id=? WHERE id=? AND profile_id=?').run(name, templateId, id, accountId).changes) throw new Error('合集不存在')
      } else {
        this.db.prepare('INSERT INTO layout_collections(id, profile_id, name, template_id) VALUES(?,?,?,?)').run(id, accountId, name, templateId)
      }
      return { id, name, templateId }
    })
  }

  assignCollection(articleId: string, accountId: string, collectionId: string | null): void {
    if (!collectionId) {
      this.db.prepare('DELETE FROM article_layout_collections WHERE article_id=?').run(articleId)
      return
    }
    const result = this.db.prepare(`INSERT INTO article_layout_collections(article_id, collection_id)
      SELECT ?, id FROM layout_collections WHERE id=? AND profile_id=?
      ON CONFLICT(article_id) DO UPDATE SET collection_id=excluded.collection_id`).run(articleId, collectionId, accountId)
    if (!result.changes) throw new Error('合集不属于此账号')
  }

  list(accountId: string): AccountLayoutTemplate[] {
    const rows = this.db.prepare('SELECT * FROM account_layout_templates WHERE profile_id=? ORDER BY updated_at DESC, id').all(accountId)
    return (rows as unknown as TemplateRow[]).map(mapTemplate)
  }

  save(input: SaveAccountLayoutTemplateInput): AccountLayoutTemplate {
    return this.transact(() => {
      const name = input.name.trim()
      const id = input.id ?? randomUUID()
      const existing = this.db.prepare('SELECT id FROM account_layout_templates WHERE profile_id=? AND name=? AND id<>?').get(input.accountId, name, id)
      if (existing) throw new Error('已有同名模板，请使用另一个名称')
      const updatedAt = new Date().toISOString()
      const styleJson = JSON.stringify(input.styleConfig)
      if (input.id) {
        const result = this.db.prepare(`
          UPDATE account_layout_templates
          SET name=?,theme_id=?,custom_css=?,style_config_json=?,style_engine=?,revision=revision+1,updated_at=?
          WHERE profile_id=? AND id=? AND revision=?
        `).run(name, input.themeId, input.customCss ?? '', styleJson, LAYOUT_ENGINE, updatedAt, input.accountId, id, input.expectedRevision)
        if (!result.changes) throw new Error('模板已更新或删除，请重新载入模板库')
      } else {
        if (!this.db.prepare('SELECT 1 FROM account_profiles WHERE id=?').get(input.accountId)) throw new Error('账号不存在')
        this.db.prepare(`
          INSERT INTO account_layout_templates(id,profile_id,name,theme_id,custom_css,style_config_json,style_engine,revision,updated_at)
          VALUES (?,?,?,?,?,?,?,1,?)
        `).run(id, input.accountId, name, input.themeId, input.customCss ?? '', styleJson, LAYOUT_ENGINE, updatedAt)
      }
      return {
        id, accountId: input.accountId, name, themeId: input.themeId, customCss: input.customCss || undefined,
        styleConfig: input.styleConfig, revision: (input.expectedRevision ?? 0) + 1, updatedAt
      }
    })
  }

  remove(accountId: string, id: string, expectedRevision: number): void {
    const result = this.db.prepare('DELETE FROM account_layout_templates WHERE profile_id=? AND id=? AND revision=?').run(accountId, id, expectedRevision)
    if (!result.changes) throw new Error('模板已更新或删除，请重新载入模板库')
  }
}
