import { randomUUID } from 'node:crypto'
import { GatewayError } from '../gateway/types.js'
import { GENERATION_DOMAIN_LABELS, type GenerationDomain } from '../../shared/contracts.js'

/**
 * 生成任务登记表。
 * - 互斥按 Lock_Key：同一锁键同时只允许一个任务（例如 article:<文章 ID>），不同锁键可以并行。
 *   旧接口 beginGeneration(domain) 以 domain 本身作为锁键，保持「同模块互斥」的原有语义。
 * - 并发按类别限流：文本类、生图类各有一个槽位池，满了排队等待而不是直接失败；
 *   上限由 setGenerationSlotLimits 注入（应用启动时接到 Settings_Store），默认文本 3、生图 2。
 * - 每个任务持有自己的 AbortController，支持按任务或按模块取消；release 只释放自己持有的锁与槽位。
 */
export type { GenerationDomain }
export type GenerationCategory = 'text' | 'image'

export interface SlotLimits { text: number; image: number }
export const DEFAULT_GENERATION_SLOT_LIMITS: Readonly<SlotLimits> = { text: 3, image: 2 }

export interface AcquireGenerationSpec {
  domain: GenerationDomain
  /** 互斥范围；缺省为 domain 本身（与旧接口等价） */
  lockKey?: string
  /** 占用的槽位类别；缺省为文本类 */
  category?: GenerationCategory
  label?: string
  taskId?: string
}

export interface GenerationLease {
  readonly taskId: string
  readonly domain: GenerationDomain
  readonly lockKey: string
  readonly category: GenerationCategory
  readonly signal: AbortSignal
  /** 释放本任务持有的锁与槽位；重复调用无副作用 */
  release(): void
}

interface LockEntry { taskId: string; domain: GenerationDomain; label: string; controller: AbortController }
interface SlotWaiter { category: GenerationCategory; controller: AbortController; grant: () => void; onAbort: () => void }

const locks = new Map<string, LockEntry>()
/**
 * 允许并发的子任务（批量生图）：同一模块下可以同时存在多个，
 * 但不与模块级互斥锁混用——批量生图不应该挡住同页面的其它生成。
 */
const children = new Map<GenerationDomain, Set<AbortController>>()
const runningSlots: Record<GenerationCategory, number> = { text: 0, image: 0 }
const slotWaiters: SlotWaiter[] = []
/** cancelAllGenerations 会整体重置计数；重置之前发出的租约之后再释放时，不能扣减新的计数 */
let slotEpoch = 0
let slotLimitProvider: () => SlotLimits = () => DEFAULT_GENERATION_SLOT_LIMITS

export class GenerationConflictError extends GatewayError {
  readonly domain: GenerationDomain
  constructor(domain: GenerationDomain, runningLabel?: string) {
    const label = runningLabel || GENERATION_DOMAIN_LABELS[domain] || domain
    super('ConflictError', `「${label}」任务正在运行中，请等待完成或先在任务中心取消`)
    this.name = 'GenerationConflictError'
    this.domain = domain
  }
}

function labelFor(domain: GenerationDomain, label?: string): string {
  return label || GENERATION_DOMAIN_LABELS[domain] || domain
}

export function beginGeneration(domain: GenerationDomain, label?: string): AbortController {
  const existing = locks.get(domain)
  if (existing) throw new GenerationConflictError(domain, existing.label)
  const controller = new AbortController()
  locks.set(domain, { taskId: randomUUID(), domain, label: labelFor(domain, label), controller })
  return controller
}

export function endGeneration(domain: GenerationDomain): void {
  locks.delete(domain)
}

/**
 * 申请一个生成任务：锁键被占用时立即以 GenerationConflictError 拒绝；
 * 锁键空闲但同类槽位已满时排队，按先来后到放行。排队期间被取消会以 CancelledError 拒绝并释放锁键。
 */
export function acquireGeneration(spec: AcquireGenerationSpec): Promise<GenerationLease> {
  const lockKey = spec.lockKey?.trim() || spec.domain
  const category: GenerationCategory = spec.category ?? 'text'
  const existing = locks.get(lockKey)
  if (existing) return Promise.reject(new GenerationConflictError(spec.domain, existing.label))
  const controller = new AbortController()
  const entry: LockEntry = { taskId: spec.taskId ?? randomUUID(), domain: spec.domain, label: labelFor(spec.domain, spec.label), controller }
  locks.set(lockKey, entry)

  let heldEpoch: number | null = null
  let released = false
  const releaseLock = (): void => {
    if (locks.get(lockKey) === entry) locks.delete(lockKey)
  }
  const lease: GenerationLease = {
    taskId: entry.taskId,
    domain: spec.domain,
    lockKey,
    category,
    signal: controller.signal,
    release: () => {
      if (released) return
      released = true
      releaseLock()
      if (heldEpoch !== null && heldEpoch === slotEpoch) runningSlots[category] = Math.max(0, runningSlots[category] - 1)
      heldEpoch = null
      pumpSlotWaiters()
    }
  }

  return new Promise<GenerationLease>((resolve, reject) => {
    const grant = (): void => {
      heldEpoch = slotEpoch
      runningSlots[category] += 1
      resolve(lease)
    }
    const queuedAhead = slotWaiters.some((waiter) => waiter.category === category)
    if (!queuedAhead && runningSlots[category] < slotLimit(category)) {
      grant()
      return
    }
    const waiter: SlotWaiter = {
      category,
      controller,
      grant,
      onAbort: () => {
        const index = slotWaiters.indexOf(waiter)
        if (index >= 0) slotWaiters.splice(index, 1)
        released = true
        releaseLock()
        reject(new GatewayError('CancelledError', '已取消排队中的生成任务'))
      }
    }
    controller.signal.addEventListener('abort', waiter.onAbort, { once: true })
    slotWaiters.push(waiter)
  })
}

function slotLimit(category: GenerationCategory): number {
  let value: number
  try {
    value = Math.floor(Number(slotLimitProvider()[category]))
  } catch {
    value = Number.NaN
  }
  return Number.isFinite(value) && value >= 1 ? value : DEFAULT_GENERATION_SLOT_LIMITS[category]
}

function pumpSlotWaiters(): void {
  for (let index = 0; index < slotWaiters.length;) {
    const waiter = slotWaiters[index]
    if (runningSlots[waiter.category] < slotLimit(waiter.category)) {
      slotWaiters.splice(index, 1)
      waiter.controller.signal.removeEventListener('abort', waiter.onAbort)
      waiter.grant()
    } else {
      index += 1
    }
  }
}

/** 注入槽位上限来源（应用启动时接到 Settings_Store）；每次分配槽位时实时读取 */
export function setGenerationSlotLimits(provider: () => SlotLimits): void {
  slotLimitProvider = provider
  pumpSlotWaiters()
}

/** 设置变更后调用：上限调大时立刻放行排队中的任务 */
export function refreshGenerationSlots(): void {
  pumpSlotWaiters()
}

export function generationSlotUsage(): Record<GenerationCategory, { running: number; waiting: number; limit: number }> {
  const usage = (category: GenerationCategory) => ({
    running: runningSlots[category],
    waiting: slotWaiters.filter((waiter) => waiter.category === category).length,
    limit: slotLimit(category)
  })
  return { text: usage('text'), image: usage('image') }
}

/** 注册一个可并发的子任务（批量生图的每一张图） */
export function beginGenerationChild(domain: GenerationDomain): AbortController {
  const controller = new AbortController()
  const set = children.get(domain) ?? new Set<AbortController>()
  set.add(controller)
  children.set(domain, set)
  return controller
}

export function endGenerationChild(domain: GenerationDomain, controller: AbortController): void {
  const set = children.get(domain)
  if (!set) return
  set.delete(controller)
  if (!set.size) children.delete(domain)
}

/** 按模块取消：中止该模块下全部任务（运行中与排队中）与子任务 */
export function cancelGeneration(domain: GenerationDomain): boolean {
  let cancelled = false
  for (const entry of [...locks.values()]) {
    if (entry.domain !== domain) continue
    entry.controller.abort()
    cancelled = true
  }
  const set = children.get(domain)
  if (set) {
    for (const child of set) child.abort()
    if (set.size) cancelled = true
    children.delete(domain)
  }
  return cancelled
}

/** 按任务取消：只中止指定任务 */
export function cancelGenerationTask(taskId: string): boolean {
  for (const entry of [...locks.values()]) {
    if (entry.taskId !== taskId) continue
    entry.controller.abort()
    return true
  }
  return false
}

export function activeGenerationDomains(): GenerationDomain[] {
  return [...new Set([...[...locks.values()].map((entry) => entry.domain), ...children.keys()])]
}

export function hasActiveGenerations(): boolean {
  return locks.size > 0 || [...children.values()].some((set) => set.size > 0)
}

/** 退出/关窗前统一中止所有在途生成（含排队中的任务）并重置槽位计数 */
export function cancelAllGenerations(): void {
  for (const entry of [...locks.values()]) entry.controller.abort()
  for (const set of children.values()) for (const controller of set) controller.abort()
  locks.clear()
  children.clear()
  slotWaiters.length = 0
  slotEpoch += 1
  runningSlots.text = 0
  runningSlots.image = 0
}