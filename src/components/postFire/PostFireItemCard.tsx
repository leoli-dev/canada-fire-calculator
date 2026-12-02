import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Field, Segmented, StatusChip, Switch } from '../../ui'
import type { PostFireExpense, PostFireIncome, ValidationIssue } from '../../engine'
import { scheduledAges } from '../../engine/postFireCashFlows'
import { useCad } from '../../format'
import { NumberInput } from '../NumberInput'
import { ScheduleEditor, SchedulePreview } from './ScheduleEditor'
import './postFire.css'

export type PostFireItem = PostFireIncome | PostFireExpense
export interface PostFireHousehold { hasPartner: boolean; selfFireAge: number; partnerFireAge: number | null; selfMaxAge: number; partnerMaxAge: number | null; selfCurrentAge?: number; partnerCurrentAge?: number | null; baseYear?: number }
export function PostFireItemCard({ kind, item, index, editing, density, issues, household, onEdit, onDone, onCancel, onChange, onRemove, onModeChange }: {
  kind: 'income' | 'expense'; item: PostFireItem; index: number; editing: boolean; density: 'guided' | 'professional'; issues: ValidationIssue[]; household: PostFireHousehold;
  onEdit(): void; onDone(): void; onCancel(): void; onChange(next: PostFireItem): void; onRemove(): void; onModeChange?(mode: 'range' | 'list'): void
}) {
  const { t } = useTranslation()
  const cad = useCad()
  const id = useId()
  const name = useRef<HTMLInputElement>(null)
  const edit = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)
  const snapshot = useRef(item)
  useLayoutEffect(() => {
    if (editing && !wasEditing.current) { snapshot.current = structuredClone(item); setAmountInvalid(false); setScheduleInvalid(false); name.current?.focus() }
    if (!editing && wasEditing.current) edit.current?.focus()
    wasEditing.current = editing
  }, [editing, item])
  const path = `${kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'}.${index}`
  const [amountInvalid, setAmountInvalid] = useState(false)
  const [scheduleInvalid, setScheduleInvalid] = useState(false)
  const errors = amountInvalid || scheduleInvalid || issues.some(issue => issue.severity === 'error')
  const income = kind === 'income' ? item as PostFireIncome : undefined
  const minAge = item.owner === 'partner' ? household.partnerFireAge ?? household.selfFireAge : household.selfFireAge
  const maxAge = item.owner === 'partner' ? household.partnerMaxAge ?? household.selfMaxAge : household.selfMaxAge
  const currentAge = (item.owner === 'partner' ? household.partnerCurrentAge : household.selfCurrentAge) ?? minAge
  const forField = (field: string) => issues.filter(issue => issue.field === `${path}.${field}`)
  const description = (field: string) => `${id}-${field}-issues`
  const messages = (field: string) => <span id={description(field)} className="post-fire-issues">{forField(field).map((issue, i) => <em key={i} className={`field-issue ${issue.severity}`}>{t(issue.key, issue.params)}</em>)}</span>
  const ages = scheduledAges(item.schedule)
  return <section role="group" aria-labelledby={`${id}-title`} className={`property-card post-fire-item post-fire-${density}${editing ? ' editing' : ''}${errors ? ' has-error' : ''}`} data-post-fire-kind={kind} data-item-id={item.id} data-search-text={item.name}>
    <div className="post-fire-item-header"><Button id={`${id}-title`} variant="ghost" className="post-fire-item-name" aria-expanded={editing} onClick={onEdit}>{item.name || t('postFire.unnamed')}</Button>{!editing && <Button ref={edit} variant="ghost" size="sm" aria-label={t('postFire.editItem', { name: item.name })} onClick={onEdit}>{t('postFire.edit')}</Button>}{errors && <StatusChip status="bad">{t('postFire.needsFix')}</StatusChip>}<Button variant="ghost" className="post-fire-remove" size="sm" aria-label={t('postFire.removeItem', { name: item.name })} onClick={() => { if ((item.annualAmount === 0 && item.name === t(`postFire.default.${kind}`, { n: index + 1 })) || window.confirm(t('postFire.confirmRemove'))) onRemove() }}>{t('postFire.remove')}</Button></div>
    {!editing ? <><p className="post-fire-summary">{ages.length ? t('postFire.summary', { amount: cad(item.annualAmount), ages: item.schedule.mode === 'list' ? ages.join(', ') : t('postFire.ageRange', { first: ages[0], last: ages[ages.length - 1] }), n: ages.length }) : t('postFire.schedule.empty')}</p><div className="post-fire-tags">{(household.hasPartner || item.owner === 'partner') && <span>{t(`migrationKinds.${item.owner}`)}</span>}<span>{t(income?.indexedToInflation ? 'postFire.indexed' : 'postFire.fixed')}</span>{income && <span>{t(income.taxable ? 'postFire.taxable' : 'postFire.notTaxable')}</span>}</div><SchedulePreview schedule={item.schedule} minAge={minAge} maxAge={maxAge} currentAge={currentAge} baseYear={household.baseYear ?? new Date().getFullYear()} />{issues.map((issue, i) => <em key={i} className={`field-issue ${issue.severity}`}>{t(issue.key, issue.params)}</em>)}</> : <>
      <Field as="div" className="field"><label htmlFor={`${id}-name`}>{t('postFire.field.name')}</label><input id={`${id}-name`} ref={name} value={item.name} aria-invalid={forField('name').some(issue => issue.severity === 'error') || undefined} aria-describedby={description('name')} onChange={event => onChange({ ...item, name: event.target.value })} />{messages('name')}</Field>
      {(household.hasPartner || item.owner === 'partner') && <Field as="div" className="field"><span id={`${id}-owner`}>{t('postFire.field.owner')}</span><Segmented aria-labelledby={`${id}-owner`} aria-invalid={forField('owner').some(issue => issue.severity === 'error') || undefined} aria-describedby={description('owner')}>{(['self', 'partner'] as const).map(owner => <Button key={owner} disabled={owner === 'partner' && !household.hasPartner} aria-pressed={item.owner === owner} onClick={() => onChange({ ...item, owner })}>{t(`migrationKinds.${owner}`)}</Button>)}</Segmented>{messages('owner')}</Field>}
      <p className="hint">{t('postFire.field.ownerHint')}</p>
      <Field as="div" className="field"><label htmlFor={`${id}-amount`}>{t(income?.indexedToInflation ? 'postFire.field.amountReal' : 'postFire.field.amountNominal')}</label><NumberInput id={`${id}-amount`} value={Number.isFinite(item.annualAmount) ? item.annualAmount : null} preserveInvalidDraft onDraftChange={raw => { const invalid = raw.trim() === '' || !Number.isFinite(Number(raw)); setAmountInvalid(invalid); return invalid }} onChange={value => { if (value !== null) onChange({ ...item, annualAmount: value }) }} invalid={amountInvalid || forField('annualAmount').some(issue => issue.severity === 'error')} describedBy={`${description('annualAmount')} ${id}-amount-draft`} />{messages('annualAmount')}{amountInvalid && <em id={`${id}-amount-draft`} className="field-issue error">{t('postFire.invalidDraft')}</em>}</Field>
      <ScheduleEditor schedule={item.schedule} minAge={minAge} maxAge={maxAge} issues={issues} path={`${path}.schedule`} onChange={schedule => onChange({ ...item, schedule })} onModeChange={onModeChange} onDraftInvalid={setScheduleInvalid} />
      {income && <><Field className="post-fire-toggle"><Switch checked={income.indexedToInflation} aria-describedby={`${id}-indexed-help`} onChange={event => onChange({ ...income, indexedToInflation: event.target.checked })} /><span>{t('postFire.field.indexed')}</span></Field><p className="hint" id={`${id}-indexed-help`}>{t('postFire.field.indexedHelp')}</p><Field className="post-fire-toggle"><input type="checkbox" checked={income.taxable} aria-describedby={`${id}-taxable-help`} onChange={event => onChange({ ...income, taxable: event.target.checked })} /><span>{t('postFire.field.taxable')}</span></Field><p className="hint" id={`${id}-taxable-help`}>{t('postFire.field.taxableHelp')}</p></>}
      <SchedulePreview schedule={item.schedule} minAge={minAge} maxAge={maxAge} currentAge={currentAge} baseYear={household.baseYear ?? new Date().getFullYear()} />
      {messages('schedule')}
      <div className="post-fire-actions"><Button onClick={() => { onChange(structuredClone(snapshot.current)); setAmountInvalid(false); setScheduleInvalid(false); onCancel() }}>{t('postFire.cancel')}</Button><Button variant="primary" disabled={errors} onClick={onDone}>{t('postFire.done')}</Button></div>
    </>}
  </section>
}
