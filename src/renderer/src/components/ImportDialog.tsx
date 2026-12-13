import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, FileUp, LoaderCircle, Upload, X } from 'lucide-react'
import type {
  ContentImportAssociations,
  ContentImportKind,
  ContentImportPreview,
  ContentImportResult
} from '../../../shared/contracts'
import { errorMessage } from '../lib'
import { ModalBase } from './ModalBase'
import { Select } from './Select'
import type { ToastState } from './Toast'
import { useConfirm } from './useConfirm'
import { confirmPublishImport } from './publish-import-conflicts'

const KIND_LABEL: Record<ContentImportKind, string> = {
  account: '账号定位',
  'hot-item': '热点',
  topic: '选题',
  framework: '框架',
  article: '文章',
  review: '评审',
  'visual-plan': '配图方案',
  'publish-form': '交付信息',
  prompt: '提示词'
}

const VERSIONABLE = new Set<ContentImportKind>(['topic', 'framework', 'article'])
const MAPPABLE = new Set<ContentImportKind>(['topic', 'publish-form'])
const IMPORT_EXAMPLES: Record<ContentImportKind, unknown> = {
  account: { '账号名称': 'AI 资讯', '目标受众': '关注 AI 的职场人', '写作风格': '简洁、客观，注明来源' },
  'hot-item': { items: [{ title: '新闻标题', url: 'https://example.com/news', sourceTitle: '原始发布方', desc: '新闻摘要', publishedAt: '2026-10-26T08:00:00+08:00' }] },
  topic: { topics: [{ title: '选题标题', fields: { '核心观点': '要表达的观点', '读者价值': '读者能获得什么', '信息来源': 'https://example.com/news' } }] },
  framework: { title: '框架标题', sections: [{ name: '开头', content: '交代背景和来源' }, { name: '正文', content: '展开观点与证据' }] },
  article: { title: '文章标题', rawMarkdown: '# 文章标题\n\n正文内容。' },
  review: { problems: [{ position: '第一段', severity: 'medium', issue: '缺少来源', suggestion: '补充原始链接' }] },
  'visual-plan': { cover: { visual: '科技主题封面', prompt: '简洁科技插画，无文字水印', overlayText: '' }, inlineImages: [], releaseImages: [] },
  'publish-form': { author: 'AI 资讯', digest: '文章摘要', contentSourceUrl: 'https://example.com/news' },
  prompt: { prompts: [{ key: 'topic.generate', content: '保留现有输出格式要求，根据已核验来源生成选题。', note: '外部导入' }] }
}

interface ImportDialogProps {
  open: boolean
  kind: ContentImportKind
  onClose(): void
  onImported(result: ContentImportResult): void
  showToast(toast: ToastState): void
  associations?: ContentImportAssociations
  articleTargetLabel?: string
  targetAccountNames?: string[]
  reviewVersions?: Array<{ id: string; versionNumber: number }>
  /** 可选目标字段，用于导入前字段映射 */
  targetFields?: string[]
}

export function ImportDialog({ open, kind, onClose, onImported, showToast, associations, targetFields, articleTargetLabel, reviewVersions, targetAccountNames }: ImportDialogProps): React.JSX.Element {
  const [content, setContent] = useState('')
  const [preview, setPreview] = useState<ContentImportPreview | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [commitMode, setCommitMode] = useState<'create' | 'new-version' | undefined>('create')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reviewVersionId, setReviewVersionId] = useState('')
  const [result, setResult] = useState<ContentImportResult>()
  const [corrections, setCorrections] = useState<Record<string, string>>({})
  const { confirm, ConfirmPortal } = useConfirm()
  const directImport = kind === 'account'
  const errorRef = useRef<HTMLParagraphElement>(null)
  const resultRef = useRef<HTMLElement>(null)
  const previewRef = useRef<HTMLElement>(null)
  const articleConflict = kind === 'article' && !articleTargetLabel && preview?.items.some(item => item.existing)

  // 短窗口下固定操作栏仍可见，但解析提示可能在折叠线下。
  useEffect(() => {
    if (!open || kind !== 'article' || busy) return
    const feedback = error ? errorRef.current : result ? resultRef.current : previewRef.current
    if (!feedback) return
    feedback.focus({ preventScroll: true })
    feedback.scrollIntoView({ block: 'start', inline: 'nearest' })
  }, [open, kind, busy, error, result, preview])

  useEffect(() => {
    if (!open) return
    setContent('')
    setPreview(null)
    setMapping({})
    setCommitMode('create')
    setBusy(false)
    setError('')
    setReviewVersionId('')
    setResult(undefined)
    setCorrections({})
  }, [open, kind])

  function adoptPreview(parsed: ContentImportPreview): void {
    setPreview(parsed)
    setMapping(Object.fromEntries(parsed.sourceFields.map((field) => [field, field])))
    const conflict = kind === 'article' && !articleTargetLabel && parsed.items.some(item => item.existing)
    setCommitMode(conflict ? undefined : 'create')
  }

  async function pickFile(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const file = await window.moliu.imports.pickFile({ kind })
      if (!file) return
      setPreview(null)
      const parsed = await window.moliu.imports.preview({ kind, filePath: file.path })
      setContent('')
      adoptPreview(parsed)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  async function parsePaste(): Promise<void> {
    if (!content.trim()) { setError('请先粘贴内容'); return }
    setBusy(true); setError(''); setPreview(null)
    try {
      const parsed = await window.moliu.imports.preview({ kind, content, format: 'json', fileName: '粘贴内容.json' })
      adoptPreview(parsed)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  async function commit(): Promise<void> {
    if (busy || !canImport) return
    setBusy(true); setError('')
    try {
      // The import service validates the payload and issues the token required to save it.
      const parsed = directImport && !result
        ? await window.moliu.imports.preview({ kind, content, format: 'json', fileName: '粘贴内容.json' })
        : preview
      if (!parsed) return
      if (parsed.errors.length || !parsed.items.length) {
        setError(parsed.errors.join('；') || '没有可导入的内容')
        return
      }
      const replacePublishFields = kind === 'publish-form'
        ? await confirmPublishImport(associations?.articleId, parsed.items[0]?.fields, mapping, confirm) : undefined
      const attempt = await window.moliu.imports.commit({
        token: parsed.token,
        associations: reviewVersions ? { ...associations, articleVersionId: reviewVersionId } : associations,
        mode: directImport ? 'create' : commitMode,
        mapping: directImport ? undefined : mapping,
        replacePublishFields,
        correctedArticleBodies: corrections
      })
      const combined = { ...attempt, created: [...(result?.created ?? []), ...attempt.created] }
      if (attempt.failed.length) {
        setPreview(parsed)
        setResult(combined)
        return
      }
      showToast({
        type: 'success',
        message: `已导入 ${combined.created.length} 条${KIND_LABEL[kind]}`
      })
      onImported(combined)
      onClose()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const canImport = directImport ? Boolean(content.trim()) : Boolean(
    preview && preview.items.length && !preview.errors.length && commitMode &&
    (!reviewVersions || reviewVersionId) && (!articleTargetLabel || preview.items.length === 1)
  )
  const closeWhenIdle = (): void => {
    if (busy) return
    if (result?.created.length) onImported(result)
    onClose()
  }

  return <>
    <ModalBase open={open} onClose={closeWhenIdle} titleId="import-dialog-title" scrollBody className={directImport ? 'import-dialog account-import-dialog' : 'import-dialog'}>
      <header>
        <div>
          <h2 id="import-dialog-title">导入{KIND_LABEL[kind]}</h2>
        </div>
        <button className="icon-button" aria-label="关闭导入" disabled={busy} onClick={closeWhenIdle}><X size={20} /></button>
      </header>

      <div className="import-source-panel">
        {targetAccountNames && <p>归属账号：{targetAccountNames.length ? targetAccountNames.join('、') : '通用选题'}</p>}
        {articleTargetLabel && <p role="status">更新 {articleTargetLabel}，保留原有关联。请选择一篇修订稿。</p>}
        {reviewVersions && <label className="field">
          <span>实际送审版本</span>
          <Select ariaLabel="实际送审版本" value={reviewVersionId} onChange={setReviewVersionId} disabled={busy}
            placeholder="请选择实际送审版本" options={reviewVersions.map(version => ({ value: version.id, label: `第 ${version.versionNumber} 版` }))} />
        </label>}
        {kind === 'article' && <div className="article-file-source">
          <button className="button secondary" aria-describedby="article-file-formats" disabled={busy || Boolean(result)} onClick={() => void pickFile()}>
            <FileUp size={16} />选择文章文件
          </button>
          <p className="micro-copy" id="article-file-formats">支持 DOCX、Markdown、TXT、CSV、JSON</p>
        </div>}
        <label className="field">
          <span className="modal-section-title">粘贴 JSON</span>
          <textarea
            name="importContent"
            data-autofocus
            autoComplete="off"
            rows={5}
            disabled={busy || Boolean(result)}
            spellCheck={false}
            value={content}
            onChange={(event) => { setContent(event.target.value); setPreview(null); setError('') }}
            placeholder={`粘贴${KIND_LABEL[kind]}内容…`}
          />
        </label>
      </div>

      <section className="import-format-help" aria-labelledby="import-example-title">
        <h3 id="import-example-title" className="modal-section-title">JSON 示例</h3>
        <pre><code>{kind === 'framework'
          ? JSON.stringify(IMPORT_EXAMPLES[kind], null, 2).replace(/\{\n\s+"name": ([^\n]+),\n\s+"content": ([^\n]+)\n\s+\}/g, '{ "name": $1, "content": $2 }')
          : JSON.stringify(IMPORT_EXAMPLES[kind], null, 2)}</code></pre>
      </section>

      {error && <p className="inline-alert" ref={errorRef} tabIndex={-1} role="alert"><AlertTriangle size={16} />{error}</p>}
      {result && <section ref={resultRef} tabIndex={-1} aria-label="导入结果">
        <p role="status">已成功 {result.created.length} 条，失败 {result.failed.length} 条</p>
        <ul>{result.failed.map(failure => <li key={failure.index}>
          第 {failure.index + 1} 条 {preview?.items[failure.index]?.title}：{failure.message}
          {kind === 'article' && result.retryIndexes?.includes(failure.index) && <label className="field">
            修正正文
            <textarea disabled={busy} value={corrections[failure.index] ?? preview?.items[failure.index]?.rawMarkdown ?? ''}
              onChange={event => setCorrections(current => ({ ...current, [failure.index]: event.target.value }))} />
          </label>}
        </li>)}</ul>
      </section>}

      {!directImport && preview && (
        <section ref={previewRef} tabIndex={-1} className="import-preview" aria-label="导入预览">
          <header>
            <strong>解析结果</strong>
            <span>{preview.items.length} 条 · 来源 {preview.source.tool} / {preview.source.format}{preview.source.fileName && kind === 'article' && ` · ${preview.source.fileName}`}</span>
          </header>
          {preview.errors.length > 0 && <p className="inline-alert article-import-feedback" role="alert">
            {preview.errors.map(message => {
              if (kind !== 'article' || preview.source.format !== 'json' || !/JSON at position|Unexpected (?:token|end)|not valid JSON/.test(message)) return message
              const position = message.match(/line (\d+) column (\d+)/)
              return `JSON 格式有误${position ? `（第 ${position[1]} 行，第 ${position[2]} 列）` : ''}，请检查引号、逗号和括号后重新解析。`
            }).join('；')}
          </p>}
          {!articleTargetLabel && preview.items.some((item) => item.existing) && VERSIONABLE.has(kind) && (
            <div className="import-conflict" role="note">
              <strong>{preview.items.filter((item) => item.existing).length} 条同来源内容已存在</strong>
              <label><input type="radio" name="import-mode" disabled={busy || Boolean(result)} checked={commitMode === 'create'} onChange={() => setCommitMode('create')} />始终新建条目</label>
              <label><input type="radio" name="import-mode" disabled={busy || Boolean(result)} checked={commitMode === 'new-version'} onChange={() => setCommitMode('new-version')} />更新为已有条目的新版本</label>
            </div>
          )}
          {preview.warnings.length > 0 && <p className="form-hint">{preview.warnings.join('；')}</p>}
          {MAPPABLE.has(kind) && preview.sourceFields.length > 0 && (
            <details className="import-mapping">
              <summary>字段映射（{preview.sourceFields.length} 个源字段）</summary>
              <div className="import-mapping-grid">
                {preview.sourceFields.map((field) => {
                  const options = [...new Set([...(targetFields ?? []), ...preview.sourceFields])]
                  return (
                    <label key={field}>
                      <span>{field}</span>
                      <Select ariaLabel={`${field} 映射到`} value={mapping[field] ?? field} onChange={(value) => setMapping((current) => ({ ...current, [field]: value }))} options={[{value:'不导入',label:'不导入'}, ...options.map((option) => ({value:option,label:option}))]} />
                    </label>
                  )
                })}
              </div>
            </details>
          )}
          {preview.items.length > 0 && (
            <ol className="import-preview-list">
              {preview.items.slice(0, 12).map((item) => (
                <li key={item.index}>
                  <strong>{item.index + 1}. {item.title}</strong>
                  {item.fields && <span>{Object.entries(item.fields).slice(0, 3).map(([name, value]) => `${name}：${value}`).join(' · ')}</span>}
                  {item.sections && <span>{item.sections.length} 个章节：{item.sections.slice(0, 4).map((section) => section.name).join(' / ')}</span>}
                  {item.rawMarkdown && <span>{item.rawMarkdown.replace(/^#.*$/gm, '').trim().slice(0, 100)}</span>}
                  {item.hotItem && <span>{item.hotItem.sourceTitle} · {item.hotItem.hotValue || '无热度'} · {item.hotItem.url || '无链接'}</span>}
                  {item.reviewProblems && <span>{item.reviewProblems.length} 条问题：{item.reviewProblems.slice(0, 3).map((problem) => problem.issue).join(' / ')}</span>}
                  {item.visualPlan && <span>封面：{item.visualPlan.cover.prompt.slice(0, 60) || '未填写提示词'} · 文内图 {item.visualPlan.inlineImages.length} 张{item.visualAssetCount ? ` · 实际图片 ${item.visualAssetCount} 张` : ''}</span>}
                  {item.warnings.length > 0 && <em>{item.warnings.join('；')}</em>}
                </li>
              ))}
            </ol>
          )}
          {preview.items.length > 12 && <p className="micro-copy">仅显示前 12 条，实际导入 {preview.items.length} 条。</p>}
        </section>
      )}

      <footer>
        {articleConflict && !result && <span className="article-conflict-note" role="status">
          同来源文章已存在，{commitMode === 'create' ? '将新建副本' : commitMode === 'new-version' ? '将更新版本' : '请选择导入方式'}
        </span>}
        <button className="button secondary" onClick={closeWhenIdle} disabled={busy}>{result ? '完成' : '取消'}</button>
        {!directImport && !preview && (
          <button className="button secondary" onClick={() => void parsePaste()} disabled={busy || !content.trim()}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <FileUp size={16} />}解析预览
          </button>
        )}
        <button className="button primary" onClick={() => void commit()} disabled={busy || !canImport || Boolean(result && !result.retryIndexes?.length)}>
          {busy ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />}{result ? '只重试失败项' : `导入${preview ? ` ${preview.items.length} 条` : ''}`}
        </button>
      </footer>
    </ModalBase>
    {ConfirmPortal}
  </>
}
