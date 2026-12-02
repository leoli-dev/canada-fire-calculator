import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from '../../store'
import { POST_FIRE_LIMITS } from '../../engine/postFireCashFlows'
import type { ValidationIssue } from '../../engine'
import { track } from '../../analytics'
import { Button } from '../../ui'
import { ProfessionalGroup, professionalSearchMatches, useProfessionalSearch } from '../ProfessionalInputs'
import { PostFireItemCard } from './PostFireItemCard'

export function ProfessionalPostFire({ issues }: { issues: ValidationIssue[] }) {
  const epoch = useStore(state => state.planEpoch)
  return <ProfessionalPostFireSession key={epoch} issues={issues} />
}

function ProfessionalPostFireSession({ issues }: { issues: ValidationIssue[] }) {
  const { t, i18n } = useTranslation()
  const { inputs, set, canonical, addPostFireItem } = useStore()
  const [editing, setEditing] = useState<string | null>(null)
  const [focusOnOpen, setFocusOnOpen] = useState(true)
  const [opener, setOpener] = useState<HTMLElement | null>(null)
  const query = useProfessionalSearch()
  const searchRequest = `${i18n.language}:${query}`
  const lastSearchRequest = useRef(searchRequest)
  const searchable = (kind: 'income' | 'expense', item: { schedule: { mode: string }; owner: string }) => [
    'name', ...((inputs.partner || item.owner === 'partner') ? ['owner'] : []), 'amountNominal', 'amountReal', 'years', ...(kind === 'income' ? ['indexed', 'taxable'] : []),
  ].map(key => t(`postFire.field.${key}`)).concat([t('postFire.schedule.range'), t('postFire.schedule.list'), ...(item.schedule.mode === 'range' ? ['from', 'to', 'every'] : ['addAges']).map(key => t(`postFire.schedule.${key}`))]).join(' ')
  const ownIssues = issues.filter(issue => /^postFire(Incomes|Expenses)(\.|$)/.test(issue.field))
  const fields = (['postFireIncomes', 'postFireExpenses'] as const).flatMap(field => [field, ...(inputs[field] ?? []).flatMap((item, index) => ['name', 'owner', 'annualAmount', ...(field === 'postFireIncomes' ? ['indexedToInflation', 'taxable'] : []), 'schedule', ...(item.schedule.mode === 'range' ? ['schedule.fromAge', 'schedule.toAge', 'schedule.everyYears'] : ['schedule.ages'])].map(key => `${field}.${index}.${key}`))])
  const canLeave = (focus = true) => {
    if (!editing) return true
    const invalidDraft = document.querySelector<HTMLElement>('.post-fire-item.editing [aria-invalid="true"]')
    if (invalidDraft) { if (focus) (invalidDraft.querySelector<HTMLElement>('button:not(:disabled), input') ?? invalidDraft).focus(); return false }
    const kind = editing.startsWith('income:') ? 'income' : 'expense'
    const id = editing.slice(kind.length + 1)
    const field = kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'
    const index = inputs[field]?.findIndex(item => item.id === id)
    if (index !== undefined && ownIssues.some(issue => issue.severity === 'error' && issue.field.startsWith(`${field}.${index}.`))) {
      if (focus) document.querySelector<HTMLElement>('.post-fire-item.editing [aria-invalid="true"]')?.focus()
      return false
    }
    return true
  }
  useEffect(() => {
    // A search request may open an editor; remounting a replaced plan may not.
    // Per-field changes also must not cause search to switch editors mid-draft.
    if (lastSearchRequest.current === searchRequest) return
    lastSearchRequest.current = searchRequest
    if (!query || !canLeave(false)) return
    const matches = (['income', 'expense'] as const).flatMap(kind => ((kind === 'income' ? inputs.postFireIncomes : inputs.postFireExpenses) ?? []).filter(item => professionalSearchMatches(query, item.name) || professionalSearchMatches(query, searchable(kind, item))).map(item => `${kind}:${item.id}`))
    if (matches.length && (!editing || !matches.includes(editing))) { setFocusOnOpen(false); setOpener(document.activeElement as HTMLElement | null); setEditing(matches[0]) }
  }, [searchRequest])
  const offset = inputs.partner ? inputs.partner.currentAge - inputs.currentAge : 0
  return <ProfessionalGroup name="postFire" title={t('ui.professional.postFire')} fields={fields} hasError={ownIssues.some(issue => issue.severity === 'error')} summary={(inputs.postFireIncomes?.length || inputs.postFireExpenses?.length) ? t('postFire.groupSummary', { incomes: inputs.postFireIncomes?.length ?? 0, expenses: inputs.postFireExpenses?.length ?? 0 }) : t('ui.professional.none')} onClose={explicit => { if (explicit || canLeave(false)) setEditing(null) }}>
    {(['income', 'expense'] as const).map(kind => {
      const field = kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'
      const items = inputs[field] ?? []
      return <div key={kind} className="post-fire-list"><h3>{t(`postFire.${kind}.title`)}</h3>{items.map((item, index) => <PostFireItemCard key={`${kind}:${item.id}`} kind={kind} item={item} index={index} editing={editing === `${kind}:${item.id}`} density="professional" focusOnOpen={focusOnOpen} returnFocusTo={opener} searchFields={searchable(kind, item)} issues={ownIssues.filter(issue => issue.field.startsWith(`${field}.${index}.`))} household={{ hasPartner: !!inputs.partner, selfFireAge: inputs.fireAge, partnerFireAge: inputs.partner ? inputs.fireAge + offset : null, selfMaxAge: inputs.lifeExpectancy, partnerMaxAge: inputs.partner ? inputs.lifeExpectancy + offset : null, selfCurrentAge: inputs.currentAge, partnerCurrentAge: inputs.partner?.currentAge ?? null, baseYear: canonical?.baseYear ?? new Date().getFullYear() }} onEdit={() => { if (editing === `${kind}:${item.id}` || canLeave()) { setFocusOnOpen(true); setOpener(null); setEditing(`${kind}:${item.id}`) } }} onDone={() => setEditing(null)} onCancel={() => setEditing(null)} onChange={next => set({ [field]: items.map((value, i) => i === index ? next : value) })} onRemove={() => { set({ [field]: items.filter((_, i) => i !== index) }); if (editing === `${kind}:${item.id}`) setEditing(null); track('post_fire_item_remove', { kind }) }} onModeChange={mode => track('post_fire_schedule_mode', { kind, mode })} />)}
        <Button className="add-item" disabled={items.length >= POST_FIRE_LIMITS.items} onClick={event => {
          if (!canLeave()) return
          const name = t(`postFire.default.${kind}`, { n: items.length + 1 })
          const id = addPostFireItem(kind, name)
          if (!id) return
          setFocusOnOpen(true); setOpener(event.currentTarget); setEditing(`${kind}:${id}`); track('post_fire_item_add', { kind })
        }}>{t(`postFire.add.${kind}`)}</Button>{items.length >= POST_FIRE_LIMITS.items && <p className="hint">{t('postFire.limit')}</p>}
        {ownIssues.filter(issue => issue.field === field).map((issue, i) => <em key={i} className={`field-issue ${issue.severity}`}>{t(issue.key, issue.params)}</em>)}
      </div>
    })}
  </ProfessionalGroup>
}
