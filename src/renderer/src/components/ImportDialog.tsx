import { useEffect, useState } from 'react'
import { AlertTriangle, FileUp, FolderOpen, LoaderCircle, Upload, X } from 'lucide-react'
import type {
  ContentImportAssociations,
  ContentImportKind,
  ContentImportPreview,
  ContentImportResult,
  PickedImportFile
} from '../../../shared/contracts'
import { errorMessage } from '../lib'
import { ModalBase } from './ModalBase'
import { Select } from './Select'
import type { ToastState } from './Toast'

const KIND_LABEL: Record<ContentImportKind, string> = {
  account: '账号定位',
  'hot-item': '热点',
  topic: '选题',
  framework: '框架',
  article: '文章',
  review: '评审',
  'visual-plan': '配图方案',
  layout: '排版稿',
  'publish-form': '交付信息',
  prompt: '提示词'
}

const KIND_FORMAT_HINT: Record<ContentImportKind, string> = {
  account: '支持 JSON / Markdown / CSV / TXT',
  'hot-item': '支持 JSON / CSV / TXT',
  topic: '支持 JSON / Markdown / CSV / TXT',
  framework: '支持 JSON / Markdown / CSV / TXT',
  article: '支持 DOCX / HTML / Markdown / JSON / CSV / TXT',
  review: '支持 Markdown / JSON / CSV / TXT',
  'visual-plan': '支持 JSON / CSV',
  layout: '支持 HTML / JSON',
  'publish-form': '支持 JSON / CSV',
  prompt: '支持 JSON'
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
  layout: { title: '排版稿标题', html: '<section><p style="font-size:16px;line-height:1.8">正文内容</p></section>' },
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
  /** 可选目标字段，用于导入前字段映射 */
  targetFields?: string[]
}

export function ImportDialog({ open, kind, onClose, onImported, showToast, associations, targetFields }: ImportDialogProps): React.JSX.Element {
  const [content, setContent] = useState('')
  const [pickedFile, setPickedFile] = useState<PickedImportFile | null>(null)
  const [preview, setPreview] = useState<ContentImportPreview | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [commitMode, setCommitMode] = useState<'create' | 'new-version'>('create')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const directImport = kind === 'account'

  useEffect(() => {
    if (!open) return
    setContent('')
    setPickedFile(null)
    setPreview(null)
    setMapping({})
    setCommitMode('create')
    setBusy(false)
    setError('')
  }, [open, kind])

  function adoptPreview(parsed: ContentImportPreview): void {
    setPreview(parsed)
    setMapping(Object.fromEntries(parsed.sourceFields.map((field) => [field, field])))
    setCommitMode('create')
  }

  async function pickLocalFile(): Promise<void> {
    if (busy) return
    setBusy(true); setError('')
    try {
      const picked = await window.moliu.imports.pickFile({ kind })
      if (!picked) return
      setPickedFile(picked)
      setContent('')
      const parsed = await window.moliu.imports.preview({ kind, filePath: picked.path })
      adoptPreview(parsed)
    } catch (reason) {
      setPreview(null)
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  async function parsePaste(): Promise<void> {
    if (!content.trim()) { setError('请先粘贴内容或选择本地文件'); return }
    setBusy(true); setError(''); setPreview(null)
    try {
      const parsed = await window.moliu.imports.preview({ kind, content })
      adoptPreview(parsed)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  async function commit(): Promise<void> {
    if (busy || (directImport ? (!content.trim() && !preview) : !preview)) return
    setBusy(true); setError('')
    try {
      // The import service validates the payload and issues the token required to save it.
      const parsed = directImport && !preview
        ? await window.moliu.imports.preview({ kind, content })
        : preview
      if (!parsed) return
      if (parsed.errors.length || !parsed.items.length) {
        setError(parsed.errors.join('；') || '没有可导入的内容')
        return
      }
      const result = await window.moliu.imports.commit({
        token: parsed.token,
        associations,
        mode: directImport ? 'create' : commitMode,
        mapping: directImport ? undefined : mapping
      })
      if (!result.created.length && result.failed.length) {
        setPreview(null)
        setError(result.failed.map((failure) => failure.message).join('；'))
        return
      }
      showToast({
        type: result.failed.length ? 'warning' : 'success',
        message: result.failed.length
          ? `导入完成：成功 ${result.created.length} 条，失败 ${result.failed.length} 条`
          : `已导入 ${result.created.length} 条${KIND_LABEL[kind]}`
      })
      onImported(result)
      onClose()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const canImport = directImport
    ? Boolean(preview ? (preview.items.length && !preview.errors.length) : content.trim())
    : Boolean(preview && preview.items.length && !preview.errors.length)
  const closeWhenIdle = (): void => { if (!busy) onClose() }

  return (
    <ModalBase open={open} onClose={closeWhenIdle} titleId="import-dialog-title" scrollBody className={directImport ? 'import-dialog account-import-dialog' : 'import-dialog'}>
      <header>
        <div>
          <h2 id="import-dialog-title">导入{KIND_LABEL[kind]}</h2>
        </div>
        <button className="icon-button" aria-label="关闭导入" disabled={busy} onClick={closeWhenIdle}><X size={20} /></button>
      </header>

      <div className="import-source-panel">
        <button type="button" className="import-file-picker" disabled={busy} onClick={() => void pickLocalFile()}>
          <FolderOpen size={20} />
          <span>
            <strong>{pickedFile ? `已选择：${pickedFile.name}` : `选择本地${KIND_LABEL[kind]}文件`}</strong>
            <small>{pickedFile ? `${(pickedFile.size / 1024).toFixed(1)} KB · 点击可更换文件` : `${KIND_FORMAT_HINT[kind]}（最大 15MB）`}</small>
          </span>
        </button>

        <label className="field">
          <span className="modal-section-title">或直接粘贴内容（自动识别格式）</span>
          <textarea
            name="importContent"
            data-autofocus
            autoComplete="off"
            rows={5}
            disabled={busy}
            spellCheck={false}
            value={content}
            onChange={(event) => { setContent(event.target.value); setPickedFile(null); setPreview(null); setError('') }}
            placeholder={`粘贴${KIND_LABEL[kind]}内容（${KIND_FORMAT_HINT[kind]}）…`}
          />
        </label>
      </div>

      <section className="import-format-help" aria-labelledby="import-example-title">
        <h3 id="import-example-title" className="modal-section-title">JSON 示例</h3>
        <pre><code>{kind === 'framework'
          ? JSON.stringify(IMPORT_EXAMPLES[kind], null, 2).replace(/\{\n\s+"name": ([^\n]+),\n\s+"content": ([^\n]+)\n\s+\}/g, '{ "name": $1, "content": $2 }')
          : JSON.stringify(IMPORT_EXAMPLES[kind], null, 2)}</code></pre>
      </section>

      {error && <p className="inline-alert" role="alert"><AlertTriangle size={16} />{error}</p>}

      {!directImport && preview && (
        <section className="import-preview" aria-label="导入预览">
          <header>
            <strong>解析结果</strong>
            <span>{preview.items.length} 条 · 来源 {preview.source.tool} / {preview.source.format}</span>
          </header>
          {preview.errors.length > 0 && <p className="inline-alert" role="alert">{preview.errors.join('；')}</p>}
          {preview.warnings.length > 0 && <p className="form-hint">{preview.warnings.join('；')}</p>}
          {preview.items.some((item) => item.existing) && VERSIONABLE.has(kind) && (
            <div className="import-conflict" role="note">
              <strong>{preview.items.filter((item) => item.existing).length} 条同来源内容已存在</strong>
              <label><input type="radio" name="import-mode" checked={commitMode === 'create'} onChange={() => setCommitMode('create')} />始终新建条目</label>
              <label><input type="radio" name="import-mode" checked={commitMode === 'new-version'} onChange={() => setCommitMode('new-version')} />更新为已有条目的新版本</label>
            </div>
          )}
          {MAPPABLE.has(kind) && preview.sourceFields.length > 0 && (
            <section className="import-mapping">
              <div className="inline-section-heading">字段映射（{preview.sourceFields.length} 个源字段）</div>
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
            </section>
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
                  {item.layout && <span>{item.layout.title} · {item.layout.plainText.length} 字 · 外部排版 HTML</span>}
                  {item.warnings.length > 0 && <em>{item.warnings.join('；')}</em>}
                </li>
              ))}
            </ol>
          )}
          {preview.items.length > 12 && <p className="micro-copy">仅显示前 12 条，实际导入 {preview.items.length} 条。</p>}
        </section>
      )}

      <footer>
        <button className="button secondary" onClick={closeWhenIdle} disabled={busy}>取消</button>
        {!directImport && !preview && (
          <button className="button secondary" onClick={() => void parsePaste()} disabled={busy || !content.trim()}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <FileUp size={16} />}解析预览
          </button>
        )}
        <button className="button primary" onClick={() => void commit()} disabled={busy || !canImport}>
          {busy ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />}导入{preview ? ` ${preview.items.length} 条` : ''}
        </button>
      </footer>
    </ModalBase>
  )
}
