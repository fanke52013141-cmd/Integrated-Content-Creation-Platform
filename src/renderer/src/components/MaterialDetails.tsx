import { ExternalLink, Image, X } from 'lucide-react'
import { useState } from 'react'
import type { Material } from '../../../shared/contracts'
import { formatDate, isSafeUrl } from '../lib'
import { MaterialDocument } from './MaterialDocument'
import { ModalBase } from './ModalBase'

export function watermarkLabel(value?: string): string {
  return value === '1' ? '有水印' : value === '0' ? '无水印' : '水印未知'
}

/** 支持远程缩略图及项目演示资源，地址缺失或失效时仍可从详情打开来源。 */
export function MaterialThumbnail({ url, title }: { url?: string; title: string }): React.JSX.Element {
  const [failedUrl, setFailedUrl] = useState<string>()
  if (!url || url === failedUrl || !(url.startsWith('/assets/') || isSafeUrl(url))) {
    return <span className="material-thumbnail-fallback" role="img" aria-label="暂无预览"><Image size={20} />暂无预览</span>
  }
  return <img className="material-thumbnail" src={url} alt={title} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} />
}

interface MaterialDetailsProps {
  material: Material
  onOpen(url: string | undefined): void
  onClose(): void
  onEdit(): void
}

export function MaterialDetails({ material, onOpen, onClose, onEdit }: MaterialDetailsProps): React.JSX.Element {
  const image = material.kind === 'image'
  const editable = material.origin === 'manual_text' && !material.hasDocument
  return <ModalBase open titleId="material-details-title" scrollBody className="material-details" onClose={onClose}>
    <header>
      <h2 id="material-details-title">素材详情</h2>
      <button className="icon-button" onClick={onClose} aria-label="关闭素材详情"><X size={20} /></button>
    </header>
    <div className="material-details-content">
      <h3>{material.title}</h3>
      {image ? <>
        <MaterialThumbnail url={material.imageUrl} title={material.title} />
        <p className="tabular">{material.imageWidth ?? '?'} × {material.imageHeight ?? '?'}{material.imageShape && ' · ' + material.imageShape} · {watermarkLabel(material.watermark)} · 授权需自行确认</p>
      </> : <p className="material-details-summary">{material.summary}</p>}
      {(material.hasDocument || material.origin === 'file_upload') && <MaterialDocument materialId={material.id} />}
      <p>来源：{material.sourceName || material.sourceNote || material.sourceUrl || '个人整理'}</p>
      {material.sourceName && material.sourceNote && <p>说明：{material.sourceNote}</p>}
      {material.sourceUrl && (material.sourceName || material.sourceNote) && <p>{material.sourceUrl}</p>}
      {material.publishedAt && <p className="tabular">发布于 {formatDate(material.publishedAt)}</p>}
      <p className="tabular">加入于 {formatDate(material.createdAt)}</p>
    </div>
    <footer>
      {material.sourceUrl && <button className="button secondary" onClick={() => onOpen(material.sourceUrl)}><ExternalLink size={16} />打开来源</button>}
      <button className="button secondary" onClick={onClose}>关闭</button>
      {editable && <button className="button primary" onClick={onEdit}>编辑文字</button>}
    </footer>
  </ModalBase>
}
