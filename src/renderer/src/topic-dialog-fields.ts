/** Pair the two compact audience fields while keeping all other fields in order. */
export function orderTopicDialogFields(names: string[]): string[] {
  const reader = names.indexOf('目标读者')
  const tone = names.indexOf('情绪基调')
  if (reader < 0 || tone < 0 || tone === reader + 1) return names
  const ordered = names.filter((name) => name !== '情绪基调')
  ordered.splice(ordered.indexOf('目标读者') + 1, 0, '情绪基调')
  return ordered
}
