import type { AccountField, AccountProfile } from './contracts.js'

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
