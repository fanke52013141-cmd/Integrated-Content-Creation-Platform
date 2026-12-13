import MarkdownIt from 'markdown-it'
import type { VisualAsset } from '../../shared/contracts.js'
import { localAssetName } from './local-assets.js'

const md = new MarkdownIt({ html: false })

/** Candidate packs include rejected generations. Only a selected cover and real Markdown
 * image nodes in the saved body are publishable; neither inventory order nor slot order is authoritative. */
export function adoptedArticleImages<T extends Pick<VisualAsset, 'id' | 'fileName' | 'kind'>>(
  markdown: string, assets: T[], coverAssetId?: string
): T[] {
  const chosen = new Map<string, T>()
  const byName = new Map(assets.map(asset => [asset.fileName, asset]))
  if (coverAssetId) {
    const cover = assets.find(asset => asset.id === coverAssetId && asset.kind === 'cover')
    if (!cover) throw new Error('已选封面不存在或不属于此文章，请重新选择封面')
    chosen.set(cover.fileName, cover)
  }
  for (const token of md.parse(markdown, {})) {
    for (const child of token.children ?? []) {
      if (child.type !== 'image') continue
      const source = String(child.attrGet('src') ?? '').match(/^moliu-asset:\/\/assets\/([^/]+)$/i)
      if (!source) continue
      const name = localAssetName(source[1])
      const asset = byName.get(name)
      if (!asset) throw new Error('正文配图不存在或不属于此文章，请重新插入后再预览')
      if (!chosen.has(name)) chosen.set(name, asset)
    }
  }
  return [...chosen.values()]
}
