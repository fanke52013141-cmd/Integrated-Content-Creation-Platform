import type { LayoutViolation } from '../../../../shared/contracts'

/** 原稿层面的降级提示不能仅靠一次性 toast；原始文字不应混入可复制/发布的成稿。 */
export function SourceWarnings({ items }: { items?: LayoutViolation[] }): React.JSX.Element | null {
  if (!items?.length) return null
  const first = items[0]
  return <div className="inline-alert" role="status"><div>
    {first.message} {first.hint}
    {items.length > 1 && <details><summary>另有 {items.length - 1} 处提醒</summary>
      {items.slice(1).map((item, index) => <p key={index}>{item.message} {item.hint}</p>)}
    </details>}
  </div></div>
}
