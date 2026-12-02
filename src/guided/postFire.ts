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
    return !field || (inputs[field] ?? []).some(item => {
      const prefix = `${field}.${item.id}.`
      if (!key.startsWith(prefix)) return false
      const property = key.slice(prefix.length)
      return !property.startsWith('schedule.') || (item.schedule.mode === 'list'
        ? property === 'schedule.list' : ['schedule.fromAge', 'schedule.toAge', 'schedule.everyYears'].includes(property))
    })
  }))
}

/** A Professional write repairs only the draft for a value it actually changes. */
export function pruneEditedPostFireDrafts(drafts: Record<string, string>, before: Inputs, after: Inputs): Record<string, string> {
  const applicable = prunePostFireDrafts(drafts, after)
  for (const field of ['postFireIncomes', 'postFireExpenses'] as const) {
    for (const item of after[field] ?? []) {
      const previous = before[field]?.find(value => value.id === item.id)
      if (!previous) continue
      const prefix = `${field}.${item.id}.`
      if (item.annualAmount !== previous.annualAmount) delete applicable[`${prefix}annualAmount`]
      if (item.schedule.mode === 'list' && previous.schedule.mode === 'list') {
        if (JSON.stringify(item.schedule.ages) !== JSON.stringify(previous.schedule.ages)) delete applicable[`${prefix}schedule.list`]
      } else if (item.schedule.mode === 'range' && previous.schedule.mode === 'range') {
        for (const key of ['fromAge', 'toAge', 'everyYears'] as const) {
          if (item.schedule[key] !== previous.schedule[key]) delete applicable[`${prefix}schedule.${key}`]
        }
      }
    }
  }
  return applicable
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
