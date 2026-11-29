import type { DatabaseSync } from 'node:sqlite'
import type { z } from 'zod'
import { writeMainLog } from '../main-log.js'

/** 一项应用设置的定义：键、校验规则与默认值 */
export interface SettingDefinition<T> {
  key: string
  schema: z.ZodType<T>
  fallback: T
}

/**
 * 应用设置（Settings_Store，表 app_settings 由迁移 v7 创建）。
 * 读取时缺失、损坏或不合法的值一律回退为默认值，并在 Main_Log 中对每个键只告警一次，
 * 保证任何一条坏数据都不会让调用方抛错。
 */
export class SettingsRepository {
  private readonly warned = new Set<string>()

  constructor(
    private readonly db: DatabaseSync,
    private readonly warn: (message: string) => void = (message) => writeMainLog('warn', message)
  ) {}

  get<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
    const row = this.db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(key) as unknown as { value_json: string } | undefined
    if (!row) return fallback
    let parsed: unknown
    try {
      parsed = JSON.parse(String(row.value_json))
    } catch {
      this.warnOnce(key, `设置「${key}」的值无法解析，已使用默认值`)
      return fallback
    }
    const result = schema.safeParse(parsed)
    if (!result.success) {
      this.warnOnce(key, `设置「${key}」的值不符合校验规则，已使用默认值`)
      return fallback
    }
    return result.data as T
  }

  read<T>(definition: SettingDefinition<T>): T {
    return this.get(definition.key, definition.schema, definition.fallback)
  }

  /** 写入设置；提供 schema 时先校验，不合法直接抛错且不落库 */
  set<T>(key: string, value: T, schema?: z.ZodType<T>): void {
    const checked = schema ? schema.parse(value) : value
    this.db.prepare(`
      INSERT INTO app_settings(key, value_json, updated_at) VALUES(?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run(key, JSON.stringify(checked) ?? 'null', new Date().toISOString())
    this.warned.delete(key)
  }

  write<T>(definition: SettingDefinition<T>, value: T): void {
    this.set(definition.key, value, definition.schema)
  }

  remove(key: string): void {
    this.db.prepare('DELETE FROM app_settings WHERE key = ?').run(key)
    this.warned.delete(key)
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.warn(message)
  }
}