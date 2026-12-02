import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '../../store'
import { createPostFireExpense, createPostFireIncome, POST_FIRE_LIMITS } from '../../engine/postFireCashFlows'
import type { ValidationIssue } from '../../engine'
import { track } from '../../analytics'
import { Button } from '../../ui'
import { ProfessionalGroup } from '../ProfessionalInputs'
import { PostFireItemCard } from './PostFireItemCard'

export function ProfessionalPostFire({ issues }: { issues: ValidationIssue[] }) {
  const { t } = useTranslation()
  const { inputs, set, canonical } = useStore()
  const [editing, setEditing] = useState<string | null>(null)
  const ownIssues = issues.filter(issue => /^postFire(Incomes|Expenses)(\.|$)/.test(issue.field))
  const fields = (['postFireIncomes', 'postFireExpenses'] as const).flatMap(field => [field, ...(inputs[field] ?? []).flatMap((item, index) => ['name', 'owner', 'annualAmount', ...(field === 'postFireIncomes' ? ['indexedToInflation', 'taxable'] : []), 'schedule', ...(item.schedule.mode === 'range' ? ['schedule.fromAge', 'schedule.toAge', 'schedule.everyYears'] : ['schedule.ages'])].map(key => `${field}.${index}.${key}`))])
  const canLeave = () => {
    if (!editing) return true
    const invalidDraft = document.querySelector<HTMLElement>('.post-fire-item.editing [aria-invalid="true"]')
    if (invalidDraft) { (invalidDraft.querySelector<HTMLElement>('button:not(:disabled), input') ?? invalidDraft).focus(); return false }
    const kind = editing.startsWith('income:') ? 'income' : 'expense'
    const id = editing.slice(kind.length + 1)
    const field = kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'
    const index = inputs[field]?.findIndex(item => item.id === id)
    if (index !== undefined && ownIssues.some(issue => issue.severity === 'error' && issue.field.startsWith(`${field}.${index}.`))) {
      document.querySelector<HTMLElement>('.post-fire-item.editing [aria-invalid="true"]')?.focus()
      return false
    }
    return true
  }
  const offset = inputs.partner ? inputs.partner.currentAge - inputs.currentAge : 0
  return <ProfessionalGroup name="postFire" title={t('ui.professional.postFire')} fields={fields} hasError={ownIssues.some(issue => issue.severity === 'error')} summary={(inputs.postFireIncomes?.length || inputs.postFireExpenses?.length) ? t('postFire.groupSummary', { incomes: inputs.postFireIncomes?.length ?? 0, expenses: inputs.postFireExpenses?.length ?? 0 }) : t('ui.professional.none')} onClose={() => setEditing(null)}>
    {(['income', 'expense'] as const).map(kind => {
      const field = kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'
      const items = inputs[field] ?? []
      return <div key={kind} className="post-fire-list"><h3>{t(`postFire.${kind}.title`)}</h3>{items.map((item, index) => <PostFireItemCard key={`${kind}:${item.id}`} kind={kind} item={item} index={index} editing={editing === `${kind}:${item.id}`} density="professional" issues={ownIssues.filter(issue => issue.field.startsWith(`${field}.${index}.`))} household={{ hasPartner: !!inputs.partner, selfFireAge: inputs.fireAge, partnerFireAge: inputs.partner ? inputs.fireAge + offset : null, selfMaxAge: inputs.lifeExpectancy, partnerMaxAge: inputs.partner ? inputs.lifeExpectancy + offset : null, selfCurrentAge: inputs.currentAge, partnerCurrentAge: inputs.partner?.currentAge, baseYear: canonical?.baseYear }} onEdit={() => { if (editing === `${kind}:${item.id}` || canLeave()) setEditing(`${kind}:${item.id}`) }} onDone={() => setEditing(null)} onCancel={() => setEditing(null)} onChange={next => set({ [field]: items.map((value, i) => i === index ? next : value) })} onRemove={() => { set({ [field]: items.filter((_, i) => i !== index) }); if (editing === `${kind}:${item.id}`) setEditing(null); track('post_fire_item_remove', { kind }) }} onModeChange={mode => track('post_fire_schedule_mode', { kind, mode })} />)}
        <Button className="add-item" disabled={items.length >= POST_FIRE_LIMITS.items} onClick={() => {
          if (!canLeave()) return
          const name = t(`postFire.default.${kind}`, { n: items.length + 1 })
          const next = kind === 'income' ? createPostFireIncome(inputs, name) : createPostFireExpense(inputs, name)
          set({ [field]: [...items, next] }); setEditing(`${kind}:${next.id}`); track('post_fire_item_add', { kind })
        }}>{t(`postFire.add.${kind}`)}</Button>{items.length >= POST_FIRE_LIMITS.items && <p className="hint">{t('postFire.limit')}</p>}
        {ownIssues.filter(issue => issue.field === field).map((issue, i) => <em key={i} className={`field-issue ${issue.severity}`}>{t(issue.key, issue.params)}</em>)}
      </div>
    })}
  </ProfessionalGroup>
}
