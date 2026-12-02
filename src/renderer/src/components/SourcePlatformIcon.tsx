import { useState } from 'react'
import type { HotSource } from '../../../shared/contracts'

const platformIcons = import.meta.glob<string>('../assets/hotspot-platforms/*.{ico,png}', { eager: true, query: '?url', import: 'default' })
const sharedPlatformIcons: Record<string, string> = {
  'zhihu-daily': 'zhihu',
  'douban-movie': 'douban-group',
  'ithome-xijiayi': 'ithome'
}

export function SourcePlatformIcon({ source }: { source: Pick<HotSource, 'id' | 'displayName'> }): React.JSX.Element {
  const id = sharedPlatformIcons[source.id] ?? source.id
  const base = '../assets/hotspot-platforms/' + id
  const icon = platformIcons[base + '.ico'] ?? platformIcons[base + '.png']
  const [failed, setFailed] = useState<string>()
  if (icon && failed !== icon) return <img alt="" src={icon} draggable={false} onError={() => setFailed(icon)} />
  return <span className="source-monogram" aria-hidden="true">{Array.from(source.displayName.trim())[0] ?? '·'}</span>
}
