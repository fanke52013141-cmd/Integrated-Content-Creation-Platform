import type { DatabaseSync } from 'node:sqlite'

/**
 * 版本化迁移框架（工程债批次 5）。
 *
 * 历史背景：schema_migrations 表此前只有哨兵值（version=2），实际迁移 = 一个巨型幂等 DDL 块
 * + ensureAddedColumns 硬编码补列清单 + 若干 ad-hoc 数据搬迁函数。这套机制只能加列/加表，
 * 无法改列/重建表，且每次 schema 演进都要往清单里堆代码。
 *
 * 新机制：
 * - 现状整条幂等管线收敛为 baseline（version 3）：打开任何旧库都先完整执行一遍幂等 DDL
 *   与历史数据搬迁（与旧行为完全一致），然后落版本号 3。
 * - 此后的 schema 演进一律在 MIGRATIONS 追加有序 step（version 4、5、…），每个 step 只跑一次：
 *   打开时读 schema_migrations 的 MAX(version)，按序执行缺失的 step 并逐个记录版本号。
 * - step 必须幂等（防手滑重复执行）且自带降级说明；改列/重建表从此有了正规通道。
 * - 打开旧库前的 .pre-optimization 备份与「更高版本拒绝打开」守卫保持不变。
 */

export interface MigrationStep {
  /** 目标版本号：严格递增，从 4 开始（3 = baseline） */
  version: number
  /** 一步做什么（进交接文档与代码评审） */
  description: string
  /**
   * 需要在外键关闭状态下执行（例如删除并重建被其他表引用的父表）。
   * 执行器会在开启事务之前关闭外键、提交前运行 foreign_key_check，结束后恢复外键。
   * 外键开启时删除父表会触发隐式 DELETE，级联删掉子表数据，所以重建父表必须声明此项。
   */
  foreignKeysOff?: boolean
  up(db: DatabaseSync): void
}

/**
 * baseline 之后的数据/schema 演进步骤（按 version 升序执行）。
 * 示例（热点自定义标签，等本框架落地后第一个接入）：
 *   { version: 4, description: '热点标签从固定枚举改为用户标签表', up(db) { …重建 hot_favorite_tags… } }
 */
export const MIGRATIONS: MigrationStep[] = [
  {
    version: 4,
    description: '热点收藏标签从固定枚举（待选题/已用）升级为用户标签表 hot_labels；重建 hot_favorite_tags 去掉 CHECK 枚举约束，存量标签值原样迁入',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS hot_labels (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          sort_order INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
      `)
      const now = new Date().toISOString()
      db.prepare('INSERT OR IGNORE INTO hot_labels(id,name,sort_order,created_at) VALUES(?,?,?,?)').run('label-default-0', '待选题', 0, now)
      db.prepare('INSERT OR IGNORE INTO hot_labels(id,name,sort_order,created_at) VALUES(?,?,?,?)').run('label-default-1', '已用', 1, now)
      // CHECK 约束只在新写入时生效：旧表的固定枚举 CHECK 会拒绝自定义标签，必须重建
      db.exec(`
        ALTER TABLE hot_favorite_tags RENAME TO hot_favorite_tags_v3;
        CREATE TABLE hot_favorite_tags (
          favorite_id TEXT NOT NULL REFERENCES hot_favorites(id) ON DELETE CASCADE,
          tag TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY(favorite_id, tag)
        );
        INSERT INTO hot_favorite_tags(favorite_id, tag, created_at) SELECT favorite_id, tag, created_at FROM hot_favorite_tags_v3;
        DROP TABLE hot_favorite_tags_v3;
      `)
      // 存量数据里若出现预置两枚举之外的值，同步补进标签表，保证引用完整
      for (const row of db.prepare('SELECT DISTINCT tag FROM hot_favorite_tags').all() as unknown as Array<{ tag: string }>) {
        db.prepare('INSERT OR IGNORE INTO hot_labels(id,name,sort_order,created_at) VALUES(?,?,?,?)')
          .run(`label-${row.tag}`, row.tag, 100, now)
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_hot_labels_name ON hot_labels(name);')
      // 旧表 RENAME 时把旧索引一并带走了，这里按原定义补回
      db.exec('CREATE INDEX IF NOT EXISTS idx_hot_favorite_tags_tag ON hot_favorite_tags(tag, favorite_id);')
    }
  },
  {
    version: 5,
    description: '新增账号标杆样文表 account_style_samples，用于按预算向框架与写作环节注入 Few-Shot 语感参考',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS account_style_samples (
          id TEXT PRIMARY KEY,
          profile_id TEXT NOT NULL REFERENCES account_profiles(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          excerpt TEXT NOT NULL,
          tag TEXT NOT NULL DEFAULT '全文语感',
          note TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_account_style_samples_profile
          ON account_style_samples(profile_id, enabled, sort_order, created_at);
      `)
    }
  },
  {
    version: 6,
    description: '新增多轮 Skill 配置表 skill_profiles，支持框架、写作、排版三大复杂环节的受控多轮修正配置持久化',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS skill_profiles (
          id TEXT PRIMARY KEY,
          stage TEXT NOT NULL CHECK(stage IN ('frameworks', 'articles', 'layouts')),
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          instructions TEXT NOT NULL DEFAULT '',
          max_rounds INTEGER NOT NULL DEFAULT 2,
          enabled INTEGER NOT NULL DEFAULT 1,
          is_builtin INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_skill_profiles_stage ON skill_profiles(stage, enabled);
      `)
    }
  },
  {
    version: 7,
    description: '新增应用设置表 app_settings（键 + JSON 值），承载并发槽位、供应商并发、用量上限、熔断阈值、文本参考单价与各环节默认模型',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `)
    }
  },
  {
    version: 8,
    description: '新增账号公众号模板库',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS account_layout_templates (
          id TEXT PRIMARY KEY,
          profile_id TEXT NOT NULL REFERENCES account_profiles(id) ON DELETE CASCADE,
          name TEXT NOT NULL COLLATE NOCASE,
          theme_id TEXT NOT NULL,
          custom_css TEXT NOT NULL DEFAULT '',
          style_config_json TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK(revision >= 1),
          updated_at TEXT NOT NULL,
          UNIQUE(profile_id, name)
        );
      `)
    }
  },
  {
    version: 9,
    description: '新增公众号合集模板关联',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS layout_collections (
          id TEXT PRIMARY KEY,
          profile_id TEXT NOT NULL REFERENCES account_profiles(id) ON DELETE CASCADE,
          name TEXT NOT NULL COLLATE NOCASE,
          template_id TEXT REFERENCES account_layout_templates(id) ON DELETE SET NULL,
          UNIQUE(profile_id, name)
        );
        CREATE TABLE IF NOT EXISTS article_layout_collections (
          article_id TEXT PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
          collection_id TEXT NOT NULL REFERENCES layout_collections(id) ON DELETE CASCADE
        );
      `)
    }
  },
  {
    version: 10,
    description: '保留旧版式缺省值，新建版式按主题继承',
    up(db) {
      // SQLite 为旧行提供缺省引擎标记，不重写历史 JSON、稿件 HTML、修订号或更新时间。
      for (const table of ['account_layout_versions', 'account_layout_drafts', 'account_layout_templates']) {
        if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'style_engine')) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN style_engine TEXT NOT NULL DEFAULT 'mly-layout-v7'`)
        }
      }
    }
  }
]

/** baseline 版本号：与现有幂等管线绑定，演进时递增 MIGRATIONS 的最后一项 version */
export const BASELINE_VERSION = 3

/** 当前库应处的最新版本（baseline + 已登记 steps） */
export function latestVersion(): number {
  return MIGRATIONS.length ? MIGRATIONS[MIGRATIONS.length - 1].version : BASELINE_VERSION
}

/** 读库当前版本：无表（全新库/旧哨兵库）按 0 处理，由调用方先跑 baseline 再补 step */
export function currentVersion(db: DatabaseSync): number {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE name='schema_migrations'").get()
  if (!table) return 0
  return Number(db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()?.version ?? 0)
}

/** 落版本号（幂等：同版本重复落不报错） */
export function recordVersion(db: DatabaseSync, version: number): void {
  db.prepare('INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(?,?)').run(version, new Date().toISOString())
}

/**
 * 打开库时执行：baseline 由调用方（AppDatabase.migrate）负责——它承载全部幂等 DDL 与
 * 历史搬迁；本函数只负责按序补跑缺失的 steps。
 * 「库版本 > 应用支持版本」的守卫在 baseline 之前由调用方用 latestVersion() 检查。
 */
export function applyPendingMigrations(db: DatabaseSync, steps: readonly MigrationStep[] = MIGRATIONS): void {
  const from = currentVersion(db)
  for (const step of steps) {
    if (step.version <= from) continue
    runMigrationStep(db, step)
  }
}

/**
 * 单个迁移步骤与它的版本号在同一事务内提交：失败整体回滚，版本号停在上一个已完成的步骤，
 * 异常继续抛给调用方。PRAGMA foreign_keys 在事务内不生效，所以必须在 BEGIN 之前切换。
 */
function runMigrationStep(db: DatabaseSync, step: MigrationStep): void {
  if (step.foreignKeysOff) db.exec('PRAGMA foreign_keys = OFF')
  try {
    db.exec('BEGIN IMMEDIATE')
    try {
      step.up(db)
      if (step.foreignKeysOff) {
        const violations = db.prepare('PRAGMA foreign_key_check').all() as unknown as Array<{ table: string }>
        if (violations.length) {
          const tables = [...new Set(violations.map((row) => String(row.table)))].join('、')
          throw new Error(`迁移 v${step.version} 外键校验失败（${tables}），已回滚`)
        }
      }
      recordVersion(db, step.version)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* SQLite 可能已自动回滚 */ }
      throw error
    }
  } finally {
    if (step.foreignKeysOff) db.exec('PRAGMA foreign_keys = ON')
  }
}
