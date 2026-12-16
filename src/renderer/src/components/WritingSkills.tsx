import { useEffect, useState } from 'react'
import type { WritingSkill } from '../../../shared/contracts'
import { errorMessage } from '../lib'
import type { ToastState } from './Toast'
import { useConfirm } from './useConfirm'

export function WritingSkills({ showToast }: { showToast(toast: ToastState): void }): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [skills, setSkills] = useState<WritingSkill[]>([])
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void window.moliu.writingSkills.list().then(items => {
      if (active) { setSkills(items); setReady(true) }
    }).catch(error => {
      if (active) showToast({ type: 'error', message: errorMessage(error) })
    })
    return () => { active = false }
  }, [showToast])

  async function update(operation: () => Promise<WritingSkill[]>): Promise<void> {
    setBusy(true)
    try {
      setSkills(await operation())
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  return <section className="panel" aria-labelledby="writing-skills-title">
    <h3 id="writing-skills-title">写作 Skill</h3>
    <p className="micro-copy">已添加的 Skill 会随每次「按框架写作」发给模型。</p>
    <div className="version-list">
      {skills.map(skill => <div className="prompt-history-row" key={skill.id}>
        <strong>{skill.name}</strong>
        <button type="button" className="button ghost compact danger-text" disabled={busy} onClick={() => void (async () => {
          if (await confirm({ title: '删除写作 Skill', message: skill.name, danger: true, confirmLabel: '删除' })) {
            await update(() => window.moliu.writingSkills.remove(skill.id))
          }
        })()}>删除</button>
      </div>)}
      <label className="field"><span>Skill 名称</span>
        <input value={name} maxLength={100} disabled={!ready || busy} onChange={event => setName(event.target.value)} />
      </label>
      <label className="field"><span>导入 Markdown</span>
        <input type="file" accept=".md,.markdown,.txt" disabled={!ready || busy} onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          setBusy(true)
          void (async () => {
            try {
              if (file.size > 64_000) throw new Error('Skill 正文最多 16,000 字符')
              const body = await file.text()
              if (body.trim().length > 16_000) throw new Error('Skill 正文最多 16,000 字符')
              setContent(body.trim())
              setName(file.name.replace(/\.[^.]+$/, '').slice(0, 100))
            } catch (error) {
              showToast({ type: 'error', message: errorMessage(error) })
            } finally {
              setBusy(false)
            }
          })()
        }} />
      </label>
      <label className="field"><span>Skill 正文</span>
        <textarea rows={5} value={content} maxLength={16_000} disabled={!ready || busy} onChange={event => setContent(event.target.value)} />
      </label>
      <div><button type="button" className="button secondary" disabled={!ready || busy || !name.trim() || !content.trim()} onClick={() => void update(async () => {
        const result = await window.moliu.writingSkills.add({ name, content })
        setName('')
        setContent('')
        return result
      })}>添加 Skill</button></div>
    </div>
    {ConfirmPortal}
  </section>
}
