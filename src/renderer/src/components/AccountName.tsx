/** Keep the distinguishing suffix visible; the two spans still expose the full accessible name. */
export function AccountName({ name }: { name: string }): React.JSX.Element {
  const letters = Array.from(name)
  const tail = letters.length > 6 ? letters.splice(-4).join('') : ''
  return <span className="account-name" title={name}><span>{letters.join('')}</span>{tail && <span>{tail}</span>}</span>
}
