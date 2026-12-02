import type { Inputs, ValidationIssue } from '../engine'
import { validatePostFireCashFlows } from '../engine/postFireCashFlows'
import type { AnswerMeta, AnswerStatus } from '../store'

export type PostFireKind = 'income' | 'expense'
export const postFireField = (kind: PostFireKind) => kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'
export const postFirePage = (kind: PostFireKind) => kind === 'income' ? 'income.postFire' : 'spending.postFire'

/** IDs, rather than positions, keep drafts attached through removals in either mode. */
export function prunePostFireDrafts(drafts: Record<string, string>, inputs: Inputs): Record<string, string> {
  return Object.fromEntries(Object.entries(drafts).filter(([key]) => {
    const field = key.startsWith('postFireIncomes.') ? 'postFireIncomes' : key.startsWith('postFireExpenses.') ? 'postFireExpenses' : null
    return !field || (inputs[field] ?? []).some(item => key.startsWith(`${field}.${item.id}.`))
  }))
}

export function postFireIssueAffects(inputs: Inputs, kind: PostFireKind, issue: ValidationIssue): boolean {
  const field = postFireField(kind), items = inputs[field] ?? []
  return issue.field === field || issue.field.startsWith(`${field}.`) || (issue.key === 'valPostFireClock' &&
    (issue.field === 'partner.currentAge' ? items.some(item => item.owner === 'partner') : items.length > 0))
}

export function postFireStatus(inputs: Inputs, kind: PostFireKind, meta?: AnswerMeta): AnswerStatus {
  const field = postFireField(kind)
  if (validatePostFireCashFlows(inputs).some(issue => issue.severity === 'error' && postFireIssueAffects(inputs, kind, issue))) return 'unknown'
  const items = inputs[field] ?? []
  if (!items.length) return meta?.status ?? 'notApplicable'
  if (meta?.status === 'unknown' && meta.origin === 'user') return 'unknown'
  if (items.some(item => item.annualAmount === 0)) return 'estimated'
  // Incoming Professional data is apparent without silently confirming it.
  return meta?.status === 'confirmed' ? 'confirmed' : 'estimated'
}
