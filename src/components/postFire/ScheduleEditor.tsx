import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Field, Segmented } from '../../ui'
import { scheduledAges } from '../../engine/postFireCashFlows'
import type { PostFireSchedule, ValidationIssue } from '../../engine'

export function convertSchedule(schedule: PostFireSchedule, mode: PostFireSchedule['mode'], minAge: number): PostFireSchedule {
  const ages = scheduledAges(schedule)
  if (mode === 'list') return { mode, ages }
  const differences = ages.slice(1).map((age, i) => age - ages[i])
  const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a
  const step = differences.length && differences.every(value => Number.isInteger(value) && value > 0)
    ? differences.reduce(gcd) : 1
  return { mode, fromAge: ages[0] ?? minAge, toAge: ages.at(-1) ?? minAge, everyYears: step }
}

export function SchedulePreview({ schedule, minAge, maxAge, currentAge, baseYear, inWindow = false }: { schedule: PostFireSchedule; minAge: number; maxAge: number; currentAge: number | null; baseYear: number; inWindow?: boolean }) {
  const { t } = useTranslation()
  if (currentAge === null) return <p className="post-fire-preview">{t('postFire.schedule.ownerUnresolved')}</p>
  const ages = scheduledAges(schedule).filter(age => Number.isInteger(age - currentAge) && age >= minAge && age <= Math.min(maxAge, currentAge + 120))
  return <div className="post-fire-preview"><p>{ages.length ? t(inWindow ? 'postFire.schedule.previewInWindow' : 'postFire.schedule.preview', { n: ages.length, first: ages[0], last: ages.at(-1), firstYear: baseYear + ages[0] - currentAge, lastYear: baseYear + ages[ages.length - 1] - currentAge, cadence: schedule.mode === 'range' ? t(schedule.everyYears === 1 ? 'postFire.schedule.yearly' : 'postFire.schedule.cadence', { n: schedule.everyYears }) : '' }) : t('postFire.schedule.empty')}</p><div className="post-fire-age-bar" aria-hidden="true">{ages.map(age => <i key={age} style={{ left: `${100 * (age - minAge) / Math.max(1, maxAge - minAge)}%` }} />)}</div></div>
}

export function ScheduleEditor({ schedule, onChange, minAge, maxAge, issues = [], path, onModeChange, onDraftInvalid, drafts, onDraftChange }: {
  drafts?: Record<string, string>; onDraftChange?(field: string, raw?: string): void;
  schedule: PostFireSchedule; onChange(next: PostFireSchedule): void; minAge: number; maxAge: number; issues?: ValidationIssue[]; path: string; onModeChange?(mode: PostFireSchedule['mode']): void; onDraftInvalid?(invalid: boolean): void
}) {
  const { t } = useTranslation()
  const id = useId()
  const [draft, setDraft] = useState(drafts?.['schedule.list'] ?? '')
  const [rangeDrafts, setRangeDrafts] = useState<Record<string, string>>(Object.fromEntries(Object.entries(drafts ?? {}).filter(([key]) => key.startsWith('schedule.') && key !== 'schedule.list').map(([key, value]) => [key.slice(9), value])))
  const [badList, setBadList] = useState(drafts?.['schedule.list'] !== undefined)
  const issue = (field: string) => issues.filter(value => value.field === `${path}.${field}`)
  const messages = (field: string) => <span id={`${id}-${field}-issue`} className="post-fire-issues">{issue(field).map((value, i) => <em key={i} className={`field-issue ${value.severity}`}>{t(value.key, value.params)}</em>)}</span>
  const add = (raw: string) => {
    if (schedule.mode !== 'list') return
    const values = raw.trim().split(/[\s,;]+/).filter(Boolean).map(Number)
    if (values.some(value => !Number.isFinite(value))) { setDraft(raw); onDraftChange?.('schedule.list', raw); setBadList(true); onDraftInvalid?.(true); return }
    setBadList(false); onDraftChange?.('schedule.list'); onDraftInvalid?.(false)
    if (values.length) onChange({ mode: 'list', ages: [...new Set([...schedule.ages, ...values])].sort((a, b) => a - b) })
    setDraft('')
  }
  return <div className="post-fire-schedule">
    <Segmented aria-label={t('postFire.field.years')}>
      {(['range', 'list'] as const).map(mode => <Button key={mode} aria-pressed={schedule.mode === mode} onClick={() => { if (mode !== schedule.mode) { for (const key of ['schedule.list', 'schedule.fromAge', 'schedule.toAge', 'schedule.everyYears']) onDraftChange?.(key); onChange(convertSchedule(schedule, mode, minAge)); setDraft(''); setRangeDrafts({}); setBadList(false); onDraftChange?.('schedule.list'); onDraftInvalid?.(false); onModeChange?.(mode) } }}>{t(`postFire.schedule.${mode}`)}</Button>)}
    </Segmented>
    {schedule.mode === 'range' ? <div className="post-fire-range">{(['fromAge', 'toAge', 'everyYears'] as const).map((field, i) => <Field as="div" key={field} className="post-fire-range-field"><label htmlFor={`${id}-${field}`}>{t(`postFire.schedule.${['from', 'to', 'every'][i]}`)}</label><span className="post-fire-unit"><input id={`${id}-${field}`} type="number" inputMode="numeric" min={i === 2 ? 1 : minAge} max={i === 2 ? 50 : maxAge} step="1" value={rangeDrafts[field] ?? schedule[field]} aria-invalid={rangeDrafts[field] === '' || issue(field).some(value => value.severity === 'error') || undefined} aria-describedby={`${id}-${field}-issue ${id}-${field}-draft`} onChange={event => { const raw = event.target.value; const next = { ...rangeDrafts, [field]: raw }; setRangeDrafts(next); onDraftChange?.(`schedule.${field}`, raw === '' ? raw : undefined); onDraftInvalid?.(Object.values(next).some(value => value === '')); if (raw !== '') onChange({ ...schedule, [field]: Number(raw) }) }} /><span>{t(i === 2 ? 'postFire.years' : 'postFire.ages')}</span></span>{messages(field)}{rangeDrafts[field] === '' && <em id={`${id}-${field}-draft`} className="field-issue error">{t('postFire.invalidDraft')}</em>}</Field>)}</div> : <Field as="div" className="post-fire-list-field"><span>{t('postFire.schedule.list')}</span><span className="post-fire-age-chips">{schedule.ages.map((age, i) => <Button key={`${age}:${i}`} variant="ghost" size="sm" className={!Number.isInteger(age) || age < minAge || age > maxAge ? 'post-fire-bad-age' : undefined} aria-label={t('postFire.removeAge', { age })} onClick={() => onChange({ mode: 'list', ages: schedule.ages.filter((_, index) => index !== i) })}>{String(age)} ×</Button>)}<input aria-label={t('postFire.schedule.addAges')} aria-invalid={badList || issue('ages').some(value => value.severity === 'error') || undefined} aria-describedby={`${id}-ages-issue ${id}-ages-draft`} inputMode="numeric" value={draft} onChange={event => { const value = event.target.value; if (/[\s,;]/.test(value)) add(value); else { setDraft(value); const invalid = value !== '' && !Number.isFinite(Number(value)); setBadList(invalid); onDraftChange?.('schedule.list', invalid ? value : undefined); onDraftInvalid?.(invalid) } }} onPaste={event => { event.preventDefault(); add(event.clipboardData.getData('text')) }} onBlur={() => { if (draft.trim()) add(draft) }} onKeyDown={event => { if (['Enter', ',', ' '].includes(event.key)) { event.preventDefault(); add(draft) } else if (event.key === 'Backspace' && !draft) onChange({ mode: 'list', ages: schedule.ages.slice(0, -1) }) }} /></span>{messages('ages')}{badList && <em id={`${id}-ages-draft`} className="field-issue error">{t('postFire.invalidAges')}</em>}</Field>}
  </div>
}
