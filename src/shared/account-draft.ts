import { WIZARD_QUESTIONS, type AccountField, type AccountProfile, type AccountProfileSummary, type WizardAnswer } from './contracts.js'

export const WIZARD_DRAFT_KEY = 'moliu:wizard-draft'

export interface WizardDraft {
  answers: WizardAnswer[]
  extraContext: string
  baseline?: Pick<AccountProfile, 'id' | 'currentVersionId' | 'versionCount'> & { pending?: boolean }
}

export function wizardDraftKey(accountId: string): string {
  return 'moliu:draft:account-wizard:' + accountId
}

export function writeWizardDraft(storage: Pick<Storage, 'setItem'>, draft: WizardDraft): void {
  const raw = JSON.stringify(draft)
  // 先绑定独立副本，切换向导或另建账号时，其他账号的补充说明仍可继续。
  if (draft.baseline) storage.setItem(wizardDraftKey(draft.baseline.id), raw)
  storage.setItem(WIZARD_DRAFT_KEY, raw)
}

export function clearWizardDraft(storage: Pick<Storage, 'getItem' | 'removeItem'>, accountId: string): void {
  storage.removeItem(wizardDraftKey(accountId))
  try {
    const current = JSON.parse(storage.getItem(WIZARD_DRAFT_KEY) ?? 'null')
    if (current?.baseline?.id === accountId) storage.removeItem(WIZARD_DRAFT_KEY)
  } catch { /* 损坏的全局索引不影响已保存或已删除的账号。 */ }
}

export function emptyWizardDraft(): WizardDraft {
  return {
    answers: WIZARD_QUESTIONS.map(({ id, question }) => ({ questionId: id, question, answer: '' })),
    extraContext: ''
  }
}

/** 旧版只存七问。新草稿仅在原账号仍是同一草稿版本时续写，不凭名称匹配其他账号。 */
export function readWizardDraft(storage: Pick<Storage, 'getItem'>, accounts: AccountProfileSummary[], accountId?: string): WizardDraft {
  try {
    const cached = JSON.parse(storage.getItem(accountId ? wizardDraftKey(accountId) : WIZARD_DRAFT_KEY) ?? 'null')
    const answers = Array.isArray(cached) ? cached : cached?.answers
    if (!Array.isArray(answers) || answers.length !== WIZARD_QUESTIONS.length ||
        !answers.every((item, index) => item?.questionId === WIZARD_QUESTIONS[index].id && typeof item.answer === 'string')) {
      return emptyWizardDraft()
    }
    const baseline = cached.baseline
    if (accountId && accountId !== baseline?.id) return emptyWizardDraft()
    if (baseline) {
      const matching = accounts.find(account => account.id === baseline.id)
      if (typeof baseline.id !== 'string' || !baseline.id || typeof baseline.currentVersionId !== 'string' ||
          !baseline.currentVersionId || baseline.versionCount !== 1 ||
          (matching ? matching.status !== 'draft' || matching.versionCount !== baseline.versionCount : baseline.pending !== true)) {
        return emptyWizardDraft()
      }
    }
    return { answers, extraContext: typeof cached.extraContext === 'string' ? cached.extraContext : '', baseline }
  } catch {
    return emptyWizardDraft()
  }
}

export function accountDraftKey(id: string): string {
  return `moliu:draft:account-fields:${id}`
}

/** 同一账号也可能已从备份恢复到其他版本，不把旧输入静默盖到新版本上。 */
export function readAccountDraft(storage: Pick<Storage, 'getItem'>, account: Pick<AccountProfile, 'id' | 'currentVersionId'>): AccountField[] | undefined {
  try {
    const cached = JSON.parse(storage.getItem(accountDraftKey(account.id)) ?? 'null')
    if (cached?.baseVersionId === account.currentVersionId && Array.isArray(cached.fields) &&
      cached.fields.every((field: AccountField) => typeof field?.id === 'string' && typeof field.name === 'string' && typeof field.value === 'string')) {
      return cached.fields
    }
  } catch { /* 缓存不可用时仍可打开已保存的版本 */ }
  return undefined
}
