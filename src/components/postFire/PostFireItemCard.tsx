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
export interface PostFireHousehold { hasPartner: boolean; selfFireAge: number; partnerFireAge: number | null; selfMaxAge: number; partnerMaxAge: number | null; selfCurrentAge: number; partnerCurrentAge: number | null; baseYear: number }
export function PostFireItemCard({ kind, item, index, editing, density, issues, household, onEdit, onDone, onCancel, onChange, onRemove, onModeChange, focusOnOpen = true, returnFocusTo, searchFields, drafts, onDraftChange, clockRepair }: {
  kind: 'income' | 'expense'; item: PostFireItem; index: number; editing: boolean; density: 'guided' | 'professional'; issues: ValidationIssue[]; household: PostFireHousehold;
  clockRepair?: React.ReactNode;
  drafts?: Record<string, string>; onDraftChange?(field: string, raw?: string): void;
  focusOnOpen?: boolean; returnFocusTo?: HTMLElement | null; searchFields?: string;
  onEdit(): void; onDone(): void; onCancel(): void; onChange(next: PostFireItem): void; onRemove(): void; onModeChange?(mode: 'range' | 'list'): void
}) {
  const { t } = useTranslation()
  const cad = useCad()
  const id = useId()
  const name = useRef<HTMLInputElement>(null)
  const edit = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)
  const snapshot = useRef(item)
  const invokingControl = useRef<HTMLElement | null>(null)
  const returnRequested = useRef(false)
  const ownerFocusRequested = useRef(false)
  useLayoutEffect(() => {
    if (editing && !wasEditing.current) {
      snapshot.current = structuredClone(item); setNameDraft(item.name); setAmountInvalid(drafts?.annualAmount !== undefined); setAmountDraft(drafts?.annualAmount); setScheduleInvalid(Object.keys(drafts ?? {}).some(key => key.startsWith('schedule.')))
      invokingControl.current = returnFocusTo ?? invokingControl.current
      if (focusOnOpen) name.current?.focus()
    }
    if (!editing && wasEditing.current) {
      const target = invokingControl.current
      if (returnRequested.current) (target?.isConnected ? target : edit.current)?.focus()
      returnRequested.current = false
      invokingControl.current = null
      setAmountInvalid(false); setAmountDraft(undefined); setScheduleInvalid(false)
    }
    if (ownerFocusRequested.current && item.owner === 'self') {
      document.getElementById(`${id}-amount`)?.focus()
      ownerFocusRequested.current = false
    }
    wasEditing.current = editing
  }, [editing, item, focusOnOpen, returnFocusTo, id])
  const beginEdit = (event: React.MouseEvent<HTMLButtonElement>) => { invokingControl.current = event.currentTarget; onEdit(); if (editing) name.current?.focus() }
  const path = `${kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'}.${index}`
  const [nameDraft, setNameDraft] = useState(item.name)
  const [amountInvalid, setAmountInvalid] = useState(drafts?.annualAmount !== undefined)
  const [amountDraft, setAmountDraft] = useState<string | undefined>(drafts?.annualAmount)
  const [scheduleInvalid, setScheduleInvalid] = useState(Object.keys(drafts ?? {}).some(key => key.startsWith('schedule.')))
  const errors = amountInvalid || scheduleInvalid || issues.some(issue => issue.severity === 'error')
  const income = kind === 'income' ? item as PostFireIncome : undefined
  const ownerResolved = item.owner === 'self' || (household.hasPartner && household.partnerFireAge !== null && household.partnerMaxAge !== null && household.partnerCurrentAge !== null)
  const minAge = item.owner === 'partner' ? household.partnerFireAge ?? 0 : household.selfFireAge
  const maxAge = item.owner === 'partner' ? household.partnerMaxAge ?? 120 : household.selfMaxAge
  const currentAge = ownerResolved ? (item.owner === 'partner' ? household.partnerCurrentAge : household.selfCurrentAge) : null
  const forField = (field: string) => issues.filter(issue => issue.field === `${path}.${field}`)
  const description = (field: string) => `${id}-${field}-issues`
  const messages = (field: string) => <span id={description(field)} className="post-fire-issues">{forField(field).map((issue, i) => <em key={i} className={`field-issue ${issue.severity}`}>{t(issue.key, issue.params)}</em>)}</span>
  const ages = scheduledAges(item.schedule)
  const invalidSchedule = issues.some(issue => issue.severity === 'error' && issue.field.startsWith(`${path}.schedule`))
  const clockInvalid = issues.some(issue => issue.key === 'valPostFireClock')
  const recordedSummary = !ownerResolved || invalidSchedule || clockInvalid
  return <section role="group" aria-labelledby={`${id}-title`} className={`property-card post-fire-item post-fire-${density}${editing ? ' editing' : ''}${errors ? ' has-error' : ''}`} data-post-fire-kind={kind} data-item-id={item.id} data-search-text={item.name} data-search-fields={searchFields}>
    <div className="post-fire-item-header"><Button id={`${id}-title`} variant="ghost" className="post-fire-item-name" aria-expanded={editing} onClick={beginEdit}>{item.name || t('postFire.unnamed')}</Button>{!editing && <Button ref={edit} variant="ghost" size="sm" aria-label={t('postFire.editItem', { name: item.name })} onClick={beginEdit}>{t('postFire.edit')}</Button>}{errors && <StatusChip status="bad">{t('postFire.needsFix')}</StatusChip>}<Button variant="ghost" className="post-fire-remove" size="sm" aria-label={t('postFire.removeItem', { name: item.name })} onClick={() => { if ((item.annualAmount === 0 && item.name === t(`postFire.default.${kind}`, { n: index + 1 })) || window.confirm(t('postFire.confirmRemove'))) onRemove() }}>{t('postFire.remove')}</Button></div>
    {clockRepair}
    {!editing ? <><p className="post-fire-summary">{recordedSummary ? t('postFire.summaryRecorded', { amount: cad(item.annualAmount), ages: ages.join(', ') }) : ages.length ? t('postFire.summary', { amount: cad(item.annualAmount), ages: item.schedule.mode === 'list' ? ages.join(', ') : t('postFire.ageRange', { first: ages[0], last: ages[ages.length - 1] }), n: ages.length }) : t('postFire.schedule.empty')}</p><div className="post-fire-tags">{(household.hasPartner || item.owner === 'partner') && <span>{t(`migrationKinds.${item.owner}`)}</span>}<span>{t(income?.indexedToInflation ? 'postFire.indexed' : 'postFire.fixed')}</span>{income && <span>{t(income.taxable ? 'postFire.taxable' : 'postFire.notTaxable')}</span>}</div>{!clockInvalid && <SchedulePreview schedule={item.schedule} minAge={minAge} maxAge={maxAge} currentAge={currentAge} baseYear={household.baseYear} inWindow={invalidSchedule} />}{issues.filter(issue => !clockRepair || issue.key !== 'valPostFireClock').map((issue, i) => <em key={i} className={`field-issue ${issue.severity}`}>{t(issue.key, issue.params)}</em>)}</> : <>
      <Field as="div" className="field"><label htmlFor={`${id}-name`}>{t('postFire.field.name')}</label><input id={`${id}-name`} ref={name} value={nameDraft} aria-invalid={forField('name').some(issue => issue.severity === 'error') || undefined} aria-describedby={description('name')} onChange={event => { setNameDraft(event.target.value); onChange({ ...item, name: event.target.value.trim() }) }} />{messages('name')}</Field>
      {(household.hasPartner || item.owner === 'partner') && <Field as="div" className="field"><span id={`${id}-owner`}>{t('postFire.field.owner')}</span><Segmented aria-labelledby={`${id}-owner`} aria-invalid={forField('owner').some(issue => issue.severity === 'error') || undefined} aria-describedby={description('owner')}>{(['self', 'partner'] as const).map(owner => <Button key={owner} disabled={owner === 'partner' && !household.hasPartner} aria-pressed={item.owner === owner} onClick={() => { ownerFocusRequested.current = owner === 'self' && !household.hasPartner; onChange({ ...item, owner }) }}>{t(`migrationKinds.${owner}`)}</Button>)}</Segmented>{messages('owner')}</Field>}
      <p className="hint">{t('postFire.field.ownerHint')}</p>
      <Field as="div" className="field" data-search-labels={`${t('postFire.field.amountNominal')} ${t('postFire.field.amountReal')}`}><label htmlFor={`${id}-amount`}>{t(income?.indexedToInflation ? 'postFire.field.amountReal' : 'postFire.field.amountNominal')}</label><NumberInput id={`${id}-amount`} value={Number.isFinite(item.annualAmount) ? item.annualAmount : null} draft={amountDraft} preserveInvalidDraft onDraftChange={raw => { const invalid = raw.trim() === '' || !Number.isFinite(Number(raw)); setAmountInvalid(invalid); setAmountDraft(invalid ? raw : undefined); onDraftChange?.('annualAmount', invalid ? raw : undefined); return invalid }} onChange={value => { if (value !== null) onChange({ ...item, annualAmount: value }) }} invalid={amountInvalid || forField('annualAmount').some(issue => issue.severity === 'error')} describedBy={`${description('annualAmount')} ${id}-amount-draft`} />{messages('annualAmount')}{amountInvalid && <em id={`${id}-amount-draft`} className="field-issue error">{t('postFire.invalidDraft')}</em>}</Field>
      <ScheduleEditor drafts={drafts} onDraftChange={onDraftChange} schedule={item.schedule} minAge={minAge} maxAge={maxAge} issues={issues} path={`${path}.schedule`} onChange={schedule => onChange({ ...item, schedule })} onModeChange={onModeChange} onDraftInvalid={setScheduleInvalid} />
      {income && <><Field className="post-fire-toggle"><Switch checked={income.indexedToInflation} aria-describedby={`${id}-indexed-help`} onChange={event => onChange({ ...income, indexedToInflation: event.target.checked })} /><span>{t('postFire.field.indexed')}</span></Field><p className="hint" id={`${id}-indexed-help`}>{t('postFire.field.indexedHelp')}</p><Field className="post-fire-toggle"><input type="checkbox" checked={income.taxable} aria-describedby={`${id}-taxable-help`} onChange={event => onChange({ ...income, taxable: event.target.checked })} /><span>{t('postFire.field.taxable')}</span></Field><p className="hint" id={`${id}-taxable-help`}>{t('postFire.field.taxableHelp')}</p></>}
      {!clockInvalid && <SchedulePreview schedule={item.schedule} minAge={minAge} maxAge={maxAge} currentAge={currentAge} baseYear={household.baseYear} inWindow={invalidSchedule} />}
      {messages('schedule')}
      <div className="post-fire-actions"><Button onClick={() => { returnRequested.current = true; onChange(structuredClone(snapshot.current)); setAmountDraft(undefined); setAmountInvalid(false); setScheduleInvalid(false); onCancel() }}>{t('postFire.cancel')}</Button><Button variant="primary" disabled={errors} onClick={() => { returnRequested.current = true; if (item.name !== item.name.trim()) onChange({ ...item, name: item.name.trim() }); onDone() }}>{t('postFire.done')}</Button></div>
    </>}
  </section>
}
