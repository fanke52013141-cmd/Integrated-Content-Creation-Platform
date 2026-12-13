import type { DatabaseSync } from 'node:sqlite'
import type { CreationResult, GenerationDomain, GenerationTask, RetryFrameworkInput, RetryTopicInput } from '../../shared/contracts.js'

type CandidatePlan = {
  label: string
  input?: RetryTopicInput | RetryFrameworkInput
  requestId?: string
}

type Retry = { taskId: string; index?: number }

/**
 * 批次按原顺序记录，不以完成顺序猜序号。原任务保留历史状态；
 * 补跑只填原来的空位，同时留下一条可追溯的独立执行记录。
 * 模型密钥不在输入里，文章复用已有请求快照，不重复保存正文。
 */
export class GenerationCandidates {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS generation_candidates (
        task_id TEXT NOT NULL REFERENCES generation_tasks(id) ON DELETE CASCADE,
        candidate_index INTEGER NOT NULL, label TEXT NOT NULL, input_json TEXT, request_id TEXT,
        result_id TEXT, failure TEXT, PRIMARY KEY (task_id, candidate_index)
      );
      CREATE INDEX IF NOT EXISTS idx_generation_candidates_request ON generation_candidates(request_id, candidate_index);
      CREATE TABLE IF NOT EXISTS generation_retries (
        retry_id TEXT PRIMARY KEY REFERENCES generation_tasks(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL REFERENCES generation_tasks(id) ON DELETE CASCADE, candidate_index INTEGER
      );
    `)
  }

  plan(taskId: string, items: CandidatePlan[]): void {
    if (this.retryOf(taskId)) return
    this.db.prepare(`INSERT INTO generation_candidates(task_id,candidate_index,label,input_json,request_id)
      SELECT ?,CAST(key AS INTEGER)+1,substr(json_extract(value,'$.label'),1,160),
             json_extract(value,'$.input'),json_extract(value,'$.requestId') FROM json_each(?)`)
      .run(taskId, JSON.stringify(items))
  }

  retryOf(taskId: string): Retry | undefined {
    const row = this.db.prepare('SELECT task_id,candidate_index FROM generation_retries WHERE retry_id=?').get(taskId)
    return row ? { taskId: String(row.task_id), index: row.candidate_index ? Number(row.candidate_index) : undefined } : undefined
  }

  retryInput(taskId: string, index: number): { domain: GenerationDomain; input: unknown; requestId?: string } {
    const row = this.db.prepare(`SELECT t.domain,t.status,c.input_json,c.request_id,c.result_id FROM generation_candidates c
      JOIN generation_tasks t ON t.id=c.task_id WHERE c.task_id=? AND c.candidate_index=?`).get(taskId, index)
    if (!row) throw new Error('原候选不存在，无法补生成')
    if (row.result_id) throw new Error('此候选已完成，不会重复生成')
    if (row.status === 'running') throw new Error('原任务仍在执行，请等待完成')
    return {
      domain: row.domain as GenerationDomain,
      input: row.input_json ? JSON.parse(String(row.input_json)) as unknown : undefined,
      requestId: row.request_id ? String(row.request_id) : undefined
    }
  }

  linkRetry(retryId: string, taskId: string, index?: number): void {
    // 在取得任务锁后再次核对，防止两个窗口对同一候选重复付费。
    if (index !== undefined) this.retryInput(taskId, index)
    this.db.prepare('INSERT INTO generation_retries(retry_id,task_id,candidate_index) VALUES(?,?,?)')
      .run(retryId, taskId, index ?? null)
  }

  linkArticleRetry(retryId: string, requestId: string, index?: number): void {
    const row = this.db.prepare('SELECT task_id FROM generation_candidates WHERE request_id=? LIMIT 1').get(requestId)
    if (row) this.linkRetry(retryId, String(row.task_id), index)
  }

  recordArticle(requestId: string, result: CreationResult): void {
    if (result.status !== 'succeeded' && result.status !== 'failed') return
    this.db.prepare(`UPDATE generation_candidates SET result_id=?,failure=coalesce(failure,?)
      WHERE request_id=? AND candidate_index=? AND result_id IS NULL`)
      .run(result.articleId ?? null, result.status === 'failed' ? result.message.slice(0, 500) : null, requestId, result.index)
  }

  record(taskId: string, index: number, result: { id: string } | { error: string }): void {
    const parent = this.retryOf(taskId)
    const updated = this.db.prepare(`UPDATE generation_candidates SET result_id=?,failure=coalesce(failure,?)
      WHERE task_id=? AND candidate_index=? AND result_id IS NULL`)
      .run('id' in result ? result.id : null, 'error' in result ? result.error.slice(0, 500) : null,
        parent?.taskId ?? taskId, parent?.index ?? index)
    if (parent && 'id' in result && !updated.changes) throw new Error('此候选已完成，本次未重复保存')
  }

  summary(taskId: string, domain: GenerationDomain, status: GenerationTask['status']): Partial<GenerationTask> {
    if (domain !== 'topics' && domain !== 'frameworks' && domain !== 'articles') return {}
    const retryOf = this.retryOf(taskId)
    if (retryOf) return { retryOf }
    const rows = this.db.prepare(`SELECT c.candidate_index,c.label,c.result_id,c.failure,
      EXISTS (SELECT 1 FROM ${domain} r WHERE r.id=c.result_id) AS available
      FROM generation_candidates c WHERE c.task_id=? ORDER BY c.candidate_index`).all(taskId)
    if (!rows.length) return {}
    const candidates = rows.map(row => ({
      index: Number(row.candidate_index),
      label: String(row.label),
      completed: Boolean(row.result_id),
      resultId: row.available ? String(row.result_id) : undefined,
      message: row.failure ? String(row.failure) : undefined
    }))
    const resultIds = candidates.flatMap(item => item.resultId ? [item.resultId] : [])
    return {
      candidates, resultIds,
      articleId: domain === 'articles' ? resultIds[0] : undefined,
      recovered: status !== 'succeeded' && status !== 'running' && candidates.every(item => item.completed)
    }
  }
}
