import { useCallback, useMemo, useSyncExternalStore } from 'react'

// 同一进程里的异步任务与后来重新挂载的编辑器共享一份暂存。
// 订阅以对象 id 分隔，切稿的第一帧也不会返回上一份内容。
const listeners = new Map<string, Set<() => void>>()
const fallback = new Map<string, string>()

function read(key: string): string {
  if (fallback.has(key)) return fallback.get(key)!
  try { return localStorage.getItem(key) ?? '' } catch { return '' }
}

function write(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
    fallback.delete(key)
  } catch { fallback.set(key, value) }
  listeners.get(key)?.forEach(notify => notify())
}

function parse<T extends object>(value: string, defaults: T): T {
  if (!value) return defaults
  try {
    const stored = JSON.parse(value)
    const parsed = { ...defaults }
    for (const key of Object.keys(defaults) as Array<keyof T>) {
      const field = stored[key]
      if (Array.isArray(defaults[key])
        ? Array.isArray(field) && field.every(item => typeof item === 'string')
        : typeof field === typeof defaults[key]) parsed[key] = field
    }
    return parsed
  } catch { return defaults }
}

export function useEditorialDraft<T extends object>(scope: string, defaults: T) {
  const key = 'moliu:draft:' + scope
  const subscribe = useCallback((notify: () => void) => {
    const active = listeners.get(key) ?? new Set<() => void>()
    active.add(notify)
    listeners.set(key, active)
    return () => {
      active.delete(notify)
      if (!active.size) listeners.delete(key)
    }
  }, [key])
  const raw = useSyncExternalStore(subscribe, () => read(key))
  const value = useMemo(() => parse(raw, defaults), [raw, defaults])
  function patch(fields: Partial<T>): void {
    write(key, JSON.stringify({ ...parse(read(key), defaults), ...fields }))
  }
  function clear(onlyIfUnchanged = false): void {
    if (!onlyIfUnchanged || read(key) === raw) write(key, '')
  }
  return { value, patch, clear, stored: Boolean(raw) }
}

export function useFrameworkDraft(framework?: { id: string; currentVersionId: string }) {
  return useEditorialDraft('framework-sections:' + (framework ? framework.id + ':' + framework.currentVersionId : 'none'), {
    names: [] as string[], contents: [] as string[]
  })
}
