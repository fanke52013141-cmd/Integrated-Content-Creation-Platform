import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Clipboard, Download, ExternalLink, Send } from 'lucide-react'
import { validPublishedUrl } from '../../../../shared/publish-cards'
import type { CardDelivery, CardGroup, CardPlatform, CardPublishForm } from '../../../../shared/publish-cards'
import { CardPreview } from './CardEditor'
import './card-delivery-panel.css'

export interface CardDeliveryPanelProps {
  platform: CardPlatform
  group: CardGroup
  form: CardPublishForm
  busy?: boolean
  onChange(form: CardPublishForm): void
  onExport(): void
  onPush?(): void
  onCopy(text: string, successMessage: string): void | Promise<void>
  onOpenCreator?(): void
  onUpdateDelivery?(deliveryId: string, status: 'pushed' | 'failed' | 'published', referenceOrUrl?: string): void
}

const platformCopy: Record<CardPlatform, { label: string; titleHint: string; titleLimit: number; bodyLabel: string }> = {
  xiaohongshu: { label: '小红书图文', titleHint: '标题', titleLimit: 20, bodyLabel: '笔记正文' },
  'wechat-newspic': { label: '小绿书', titleHint: '图片消息标题', titleLimit: 32, bodyLabel: '图片说明' }
}

const deliveryStatus: Record<CardDelivery['status'], string> = {
  exported: '已导出',
  pushed: '已推送草稿',
  unknown: '待核对',
  failed: '交付失败',
  published: '已发布'
}

export function CardDeliveryPanel({
  platform,
  group,
  form,
  busy = false,
  onChange,
  onExport,
  onPush,
  onCopy,
  onOpenCreator,
  onUpdateDelivery
}: CardDeliveryPanelProps): React.JSX.Element {
  const copy = platformCopy[platform]
  const allPageIds = group.pages.map(page => page.id)
  const pageIds = normalizePageIds(form.pageIds, allPageIds)
  const pages = useMemo(() => {
    const byId = new Map(group.pages.map(page => [page.id, page]))
    return pageIds.flatMap(id => {
      const page = byId.get(id)
      return page ? [page] : []
    })
  }, [group.pages, pageIds])
  const deliveries = useMemo(
    () => group.deliveries.filter(delivery => delivery.platform === platform).slice().sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    [group.deliveries, platform]
  )
  const [references, setReferences] = useState<Record<string, string>>({})

  useEffect(() => {
    setReferences(current => Object.fromEntries(
      deliveries.map(delivery => [delivery.id, current[delivery.id] ?? delivery.url ?? ''])
    ))
  }, [deliveries])

  const update = (patch: Partial<CardPublishForm>): void => onChange({ ...form, ...patch })
  const updatePageIds = (next: string[]): void => update({ pageIds: next })
  const togglePage = (pageId: string): void => {
    if (pageIds.includes(pageId)) updatePageIds(pageIds.filter(id => id !== pageId))
    else updatePageIds([...pageIds, pageId])
  }
  const movePage = (index: number, direction: -1 | 1): void => {
    const target = index + direction
    if (target < 0 || target >= pageIds.length) return
    const next = [...pageIds]
    const current = next[index]
    next[index] = next[target]
    next[target] = current
    updatePageIds(next)
  }
  const publishedContent = [form.body.trim(), form.topics.trim()].filter(Boolean).join(form.body.trim() && form.topics.trim() ? '\n\n' : '')

  return <section className="card-delivery-panel" aria-label={copy.label + '交付设置'}>
    <header className="card-delivery-head">
      <div>
        <span className="eyebrow">发布草稿</span>
        <h3>{copy.label}</h3>
      </div>
      <span className="badge neutral">{pages.length} 张图</span>
    </header>

    <div className="card-delivery-fields">
      <label className="field">
        <span>{copy.titleHint} <em>必填</em></span>
        <input
          value={form.title}
          maxLength={copy.titleLimit}
          disabled={busy}
          onChange={event => update({ title: event.target.value })}
          placeholder={platform === 'xiaohongshu' ? '说清楚读者会得到什么' : '填写图片消息标题'}
        />
        <small className={form.title.length > copy.titleLimit ? 'field-error' : 'micro-copy'}>{form.title.length}/{copy.titleLimit}</small>
      </label>
      <label className="field card-delivery-body">
        <span>{copy.bodyLabel}{platform === 'xiaohongshu' ? <em>必填</em> : null}</span>
        <textarea
          value={form.body}
          disabled={busy}
          rows={5}
          onChange={event => update({ body: event.target.value })}
          placeholder={platform === 'xiaohongshu' ? '补充卡片里放不下的适用范围、例子或来源' : '可选，作为团队内部交付说明保存'}
        />
      </label>
      {platform === 'xiaohongshu' ? <label className="field">
        <span>话题 <small>可选</small></span>
        <input
          value={form.topics}
          disabled={busy}
          onChange={event => update({ topics: event.target.value })}
          placeholder="#AI #效率工具"
        />
      </label> : <label className="field">
        <span>摘要 <small>可选</small></span>
        <input
          value={form.digest}
          maxLength={120}
          disabled={busy}
          onChange={event => update({ digest: event.target.value })}
          placeholder="图片消息摘要"
        />
      </label>}
    </div>

    <div className="card-delivery-pages">
      <div className="card-delivery-subhead"><strong>本次交付的图片</strong><small>拖动编辑区的顺序后，也可在这里按平台单独调整。</small></div>
      {group.pages.map((page) => {
        const index = pageIds.indexOf(page.id)
        const selected = index >= 0
        return <div className={'card-delivery-page' + (selected ? ' selected' : '')} key={page.id}>
          <label>
            <input type="checkbox" checked={selected} disabled={busy} onChange={() => togglePage(page.id)} />
            <span>{selected ? String(index + 1).padStart(2, '0') + ' · ' : ''}{page.title || page.type}</span>
          </label>
          {selected ? <div className="card-delivery-page-actions">
            <button type="button" className="icon-button" aria-label="上移图片" title="上移" disabled={busy || index === 0} onClick={() => movePage(index, -1)}><ChevronUp size={15} /></button>
            <button type="button" className="icon-button" aria-label="下移图片" title="下移" disabled={busy || index === pageIds.length - 1} onClick={() => movePage(index, 1)}><ChevronDown size={15} /></button>
          </div> : null}
        </div>
      })}
    </div>

    <footer className="card-delivery-actions">
      <button type="button" className="button secondary" disabled={busy || !pages.length || !form.title.trim()} onClick={onExport}><Download size={16} />导出组图</button>
      <button type="button" className="button ghost" disabled={busy || !form.title.trim()} onClick={() => void onCopy(form.title.trim(), '已复制标题')}><Clipboard size={16} />复制标题</button>
      <button type="button" className="button ghost" disabled={busy || !publishedContent} onClick={() => void onCopy(publishedContent, platform === 'xiaohongshu' ? '已复制正文和话题' : '已复制图片说明')}><Clipboard size={16} />复制{platform === 'xiaohongshu' ? '正文和话题' : '图片说明'}</button>
      {onPush ? <button type="button" className="button primary" disabled={busy || !pages.length || !form.title.trim() || form.title.trim().length > copy.titleLimit} onClick={onPush}><Send size={16} />推送小绿书草稿</button> : null}
      {onOpenCreator ? <button type="button" className="button ghost" disabled={busy} onClick={onOpenCreator}><ExternalLink size={16} />{platform === 'xiaohongshu' ? '打开创作中心' : '打开公众号后台'}</button> : null}
    </footer>

    {deliveries.length ? <section className="card-delivery-history" aria-label={copy.label + '交付记录'}>
      <div className="card-delivery-subhead"><strong>交付记录</strong></div>
      {deliveries.map(delivery => <DeliveryRow
        key={delivery.id}
        delivery={delivery}
        reference={references[delivery.id] ?? ''}
        disabled={busy}
        onReference={value => setReferences(current => ({ ...current, [delivery.id]: value }))}
        onResolve={onUpdateDelivery}
      />)}
    </section> : null}
  </section>
}

function DeliveryRow({ delivery, reference, disabled, onReference, onResolve }: {
  delivery: CardDelivery
  reference: string
  disabled: boolean
  onReference(value: string): void
  onResolve?: CardDeliveryPanelProps['onUpdateDelivery']
}): React.JSX.Element {
  const validUrl = validPublishedUrl(delivery.platform, reference.trim())
  const canResolve = Boolean(onResolve && (delivery.status === 'unknown' || delivery.status === 'exported' || delivery.status === 'pushed'))
  return <article className="card-delivery-history-row">
    <div>
      <strong>{delivery.title || '未命名图文'}</strong>
      <small>{formatTime(delivery.createdAt)} · {deliveryStatus[delivery.status]} · {delivery.pageIds.length} 张图</small>
      {delivery.error ? <small className="field-error">{delivery.error}</small> : null}
      {delivery.status === 'exported' && delivery.reference ? <small>导出目录：{delivery.reference}</small> : null}
      {delivery.status === 'pushed' && delivery.reference ? <small>草稿 ID　{delivery.reference}</small> : null}
      {delivery.pages?.length ? <details><summary>查看交付快照</summary>
        <p>{delivery.form.body || delivery.form.digest}</p>
        {delivery.form.topics && <p>{delivery.form.topics}</p>}
        <ol>{delivery.pages.map(page => <li key={page.id}><CardPreview page={page} /></li>)}</ol>
      </details> : null}
    </div>
    {canResolve ? <div className="card-delivery-resolve">
      <input
        value={reference}
        disabled={disabled}
        onChange={event => onReference(event.target.value)}
        aria-label={delivery.status === 'unknown' ? '草稿标识或核对说明' : '发布链接'}
        placeholder={delivery.status === 'unknown' ? '草稿标识或核对说明' : '发布链接'}
        aria-invalid={delivery.status !== 'unknown' && Boolean(reference.trim()) && !validUrl}
      />
      {delivery.status !== 'unknown' && reference.trim() && !validUrl && <small className="field-error" role="alert">
        请填写{delivery.platform === 'xiaohongshu' ? '小红书' : '公众号'}的 HTTPS 发布链接
      </small>}
      {delivery.status === 'unknown' ? <>
        <button type="button" className="button ghost compact" disabled={disabled} onClick={() => onResolve?.(delivery.id, 'pushed', reference.trim() || undefined)}><Check size={15} />已找到草稿</button>
        <button type="button" className="button ghost compact" disabled={disabled} onClick={() => onResolve?.(delivery.id, 'failed', reference.trim() || undefined)}>确认失败</button>
      </> : <button type="button" className="button ghost compact" disabled={disabled || !validUrl} onClick={() => onResolve?.(delivery.id, 'published', reference.trim())}><Check size={15} />标为已发布</button>}
    </div> : delivery.url ? <a href={delivery.url} target="_blank" rel="noreferrer">打开发布链接</a> : null}
  </article>
}

function normalizePageIds(saved: string[] | undefined, allPageIds: string[]): string[] {
  if (!saved) return allPageIds
  const known = new Set(allPageIds)
  return saved.filter((id, index) => known.has(id) && saved.indexOf(id) === index)
}

function formatTime(value: string): string {
  const timestamp = Date.parse(value)
  return Number.isNaN(timestamp) ? value : new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(timestamp)
}
