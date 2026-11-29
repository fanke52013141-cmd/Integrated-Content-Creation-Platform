import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AppDatabase } from '../src/main/database.js'
import { applyPendingMigrations, BASELINE_VERSION, currentVersion, latestVersion, recordVersion, type MigrationStep } from '../src/main/db/migrations.js'

const dirs: string[] = []
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }) })

function baselineDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)')
  recordVersion(db, BASELINE_VERSION)
  return db
}

const tableExists = (db: DatabaseSync, name: string): boolean =>
  Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name))
const count = (db: DatabaseSync, table: string): number =>
  Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n)
const foreignKeysOn = (db: DatabaseSync): number =>
  Number((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys)

/** 模拟批次 F 要重建的 publish_channels：父表带单例 CHECK，子表一个级联删除、一个普通引用 */
function seedChannels(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE channels (id TEXT PRIMARY KEY CHECK(id = 'only'), name TEXT NOT NULL);
    CREATE TABLE secrets (channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE, secret TEXT NOT NULL);
    CREATE TABLE pubs (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id));
    INSERT INTO channels VALUES ('only', '公众号');
    INSERT INTO secrets VALUES ('only', 'encrypted-secret');
    INSERT INTO pubs VALUES ('p1', 'only');
  `)
}

const rebuildChannels = (db: DatabaseSync): void => {
  db.exec(`
    CREATE TABLE channels_new (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    INSERT INTO channels_new SELECT id, name FROM channels;
    DROP TABLE channels;
    ALTER TABLE channels_new RENAME TO channels;
  `)
}

describe('Migration_Runner transactions (Req 4.1, 4.2)', () => {
  it('commits each step with its version and rolls back a failing step entirely', () => {
    const db = baselineDb()
    try {
      const steps: MigrationStep[] = [
        { version: 4, description: 'ok', up: (d) => d.exec('CREATE TABLE ok_a (id INTEGER)') },
        { version: 5, description: 'boom', up: (d) => { d.exec('CREATE TABLE half_done (id INTEGER)'); throw new Error('boom') } },
        { version: 6, description: 'never', up: (d) => d.exec('CREATE TABLE never_run (id INTEGER)') }
      ]
      expect(() => applyPendingMigrations(db, steps)).toThrow('boom')
      expect(currentVersion(db)).toBe(4)
      expect(tableExists(db, 'ok_a')).toBe(true)
      expect(tableExists(db, 'half_done')).toBe(false)
      expect(tableExists(db, 'never_run')).toBe(false)
    } finally { db.close() }
  })
})

describe('Migration_Runner foreign-key-off rebuild (Req 4.7-4.9)', () => {
  it('rebuilding a referenced parent with foreign keys on fails and the transaction keeps data intact', () => {
    const db = baselineDb()
    try {
      seedChannels(db)
      expect(() => applyPendingMigrations(db, [{ version: 4, description: 'unsafe', up: rebuildChannels }])).toThrow()
      expect(currentVersion(db)).toBe(BASELINE_VERSION)
      expect(count(db, 'secrets')).toBe(1)
      expect(count(db, 'pubs')).toBe(1)
    } finally { db.close() }
  })

  it('a foreignKeysOff step rebuilds the parent without losing child rows and restores foreign keys', () => {
    const db = baselineDb()
    try {
      seedChannels(db)
      applyPendingMigrations(db, [{ version: 4, description: 'safe rebuild', foreignKeysOff: true, up: rebuildChannels }])
      expect(currentVersion(db)).toBe(4)
      expect(db.prepare('SELECT channel_id, secret FROM secrets').all().map((row) => ({ ...row }))).toEqual([{ channel_id: 'only', secret: 'encrypted-secret' }])
      expect(db.prepare('SELECT id, channel_id FROM pubs').all().map((row) => ({ ...row }))).toEqual([{ id: 'p1', channel_id: 'only' }])
      expect(db.prepare('PRAGMA foreign_key_check').all()).toHaveLength(0)
      expect(foreignKeysOn(db)).toBe(1)
      expect(() => db.prepare("INSERT INTO channels VALUES ('second', '矩阵号')").run()).not.toThrow()
    } finally { db.close() }
  })

  it('rolls back a foreignKeysOff step that leaves orphan rows and names the table', () => {
    const db = baselineDb()
    try {
      seedChannels(db)
      const orphan: MigrationStep = { version: 4, description: 'orphan', foreignKeysOff: true, up: (d) => d.exec("INSERT INTO pubs VALUES ('p2', 'missing')") }
      expect(() => applyPendingMigrations(db, [orphan])).toThrow(/pubs/)
      expect(currentVersion(db)).toBe(BASELINE_VERSION)
      expect(count(db, 'pubs')).toBe(1)
      expect(foreignKeysOn(db)).toBe(1)
    } finally { db.close() }
  })
})

describe('Pre-migration backup (Req 4.3-4.6)', () => {
  function olderDatabase(): { dir: string; file: string; target: number } {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-premig-'))
    dirs.push(dir)
    const file = join(dir, 'moliu.db')
    new AppDatabase(file).close()
    const target = latestVersion()
    const raw = new DatabaseSync(file)
    raw.prepare('DELETE FROM schema_migrations WHERE version >= ?').run(target)
    raw.close()
    return { dir, file, target }
  }

  it('does not back up a brand-new database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-premig-fresh-'))
    dirs.push(dir)
    new AppDatabase(join(dir, 'moliu.db')).close()
    expect(readdirSync(dir).some((name) => name.includes('.pre-v'))).toBe(false)
  })

  it('backs up before pending steps and keeps only the three newest pre-v backups', () => {
    const { dir, file, target } = olderDatabase()
    for (const version of [target - 4, target - 3, target - 2, target - 1]) writeFileSync(join(dir, `moliu.db.pre-v${version}`), 'old')
    writeFileSync(join(dir, 'moliu.db.pre-restore'), 'keep')
    new AppDatabase(file).close()
    const names = readdirSync(dir)
    expect(names).toContain(`moliu.db.pre-v${target}`)
    expect(names).toContain(`moliu.db.pre-v${target - 1}`)
    expect(names).toContain(`moliu.db.pre-v${target - 2}`)
    expect(names).not.toContain(`moliu.db.pre-v${target - 3}`)
    expect(names).not.toContain(`moliu.db.pre-v${target - 4}`)
    expect(names).toContain('moliu.db.pre-restore')
    expect(names).toContain('moliu.db.pre-optimization')
  })

  it('refuses to migrate when the pre-migration backup cannot be written', () => {
    const { dir, file, target } = olderDatabase()
    mkdirSync(join(dir, `moliu.db.pre-v${target}`, 'blocker'), { recursive: true })
    expect(() => new AppDatabase(file)).toThrow('迁移前备份失败')
    const check = new DatabaseSync(file)
    try { expect(currentVersion(check)).toBe(target - 1) } finally { check.close() }
  })
})