import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStore, type AnswerMeta } from '../../store'
import { validatePostFireCashFlows, POST_FIRE_LIMITS } from '../../engine/postFireCashFlows'
import { postFireField, postFirePage, postFireIssueAffects, type PostFireKind } from '../../guided/postFire'
import { questionForField, questionTitleKey } from '../../guided/questionCatalog'
import { Button, Callout } from '../../ui'
import { useCad } from '../../format'
import { track } from '../../analytics'
import { PostFireItemCard } from '../postFire/PostFireItemCard'
import { ChoiceGroup } from './QuestionPage'

export function GuidedPostFireChoice({ kind }: { kind: PostFireKind }) {
  const { t } = useTranslation()
  const state = useStore()
  const field = postFireField(kind), page = postFirePage(kind)
  const items = state.inputs[field] ?? []
  const answer = state.questionAnswers[page]
  const value = answer === 'unknown' ? 'unknown' : items.length ? 'yes' : answer as string | undefined
  return <><ChoiceGroup id={page} value={value} options={[
    { value: 'no', label: t('questionnaire.choice.no') },
    { value: 'yes', label: t('questionnaire.choice.yes') },
    { value: 'unknown', label: t('postFire.unsure') },
  ]} onChange={choice => {
    if (choice === 'no' && items.length && !window.confirm(t('questionnaire.confirmRemoveValue'))) return
    if (choice === 'yes' && !items.length) {
      if (state.addPostFireItem(kind, t(`postFire.default.${kind}`, { n: 1 }))) track('post_fire_item_add', { kind })
    }
    const latest = useStore.getState()
    latest.editGuidedPostFire(kind, choice === 'no' ? [] : latest.inputs[field] ?? [], choice as 'yes' | 'no' | 'unknown', 'choice')
    if (choice === 'yes') {
      latest.setActivePage(`${page}.items`)
      window.location.hash = `#/guided/${kind === 'income' ? 'income' : 'spending'}/${page}.items`
    }
  }} />{items.length > 0 && <p className="answer-feedback">{t('postFire.recorded', { count: items.length })}{' '}<Button variant="link" onClick={() => {
    state.setActivePage(`${page}.items`)
    window.location.hash = `#/guided/${kind === 'income' ? 'income' : 'spending'}/${page}.items`
  }}>{t('guidedEdit')}</Button></p>}</>
}

export function GuidedPostFireItems({ kind }: { kind: PostFireKind }) {
  const { t } = useTranslation()
  const cad = useCad()
  const state = useStore()
  const field = postFireField(kind)
  const items = state.inputs[field] ?? []
  const [editing, setEditing] = useState<string | null>(() => items.find(item => Object.keys(state.draftByField).some(key => key.startsWith(`${field}.${item.id}.`)))?.id ?? (items.length === 1 && items[0].annualAmount === 0 ? items[0].id : null))
  const [opener, setOpener] = useState<HTMLElement | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const openingMeta = useRef<AnswerMeta | undefined>(structuredClone(state.answerMeta[field]))
  const openingChoice = useRef(state.questionAnswers[postFirePage(kind)])
  const clearDrafts = (id: string) => useStore.setState(current => ({ draftByField: Object.fromEntries(Object.entries(current.draftByField).filter(([key]) => !key.startsWith(`${field}.${id}.`))) }))
  const issues = validatePostFireCashFlows(state.inputs).filter(issue => postFireIssueAffects(state.inputs, kind, issue))
  const offset = state.inputs.partner ? state.inputs.partner.currentAge - state.inputs.currentAge : 0
  const canLeave = () => {
    const invalid = root.current?.querySelector<HTMLElement>('.editing [aria-invalid="true"]')
    if (invalid) { (invalid.querySelector<HTMLElement>('input, button:not(:disabled)') ?? invalid).focus(); return false }
    return true
  }
  const begin = (id: string, control: HTMLElement | null = null) => {
    if (editing === id || !canLeave()) return
    openingMeta.current = structuredClone(useStore.getState().answerMeta[field])
    openingChoice.current = useStore.getState().questionAnswers[postFirePage(kind)]
    setOpener(control); setEditing(id)
  }
  return <div ref={root} data-testid={`guided-post-fire-${kind}`}>
    <p>{t(`postFire.${kind}.itemsIntro`)}</p>
    {kind === 'expense' && <Callout>{t('postFire.expense.callout', { living: cad(state.inputs.retirementSpending) })}</Callout>}
    <div className="post-fire-list">{items.map((item, index) => <PostFireItemCard key={`${kind}:${item.id}`} kind={kind} item={item} index={index} density="guided" editing={editing === item.id} returnFocusTo={opener}
      issues={issues.filter(issue => issue.field.startsWith(`${field}.${index}.`) || (issue.key === 'valPostFireClock' && (issue.field !== 'partner.currentAge' || item.owner === 'partner')))}
      clockRepair={issues.filter(issue => issue.key === 'valPostFireClock' && (issue.field !== 'partner.currentAge' || item.owner === 'partner')).map(issue => {
        const destination = questionForField(issue.field)!
        return <p key={issue.field} className="field-issue error">{t(issue.key, issue.params)}{' '}<a href={`#/guided/${destination.categoryId}/${destination.id}`}>{t(questionTitleKey(destination, state.inputs))}</a></p>
      })}
      household={{ hasPartner: !!state.inputs.partner, selfFireAge: state.inputs.fireAge, partnerFireAge: state.inputs.partner ? state.inputs.fireAge + offset : null, selfMaxAge: state.inputs.lifeExpectancy, partnerMaxAge: state.inputs.partner ? state.inputs.lifeExpectancy + offset : null, selfCurrentAge: state.inputs.currentAge, partnerCurrentAge: state.inputs.partner?.currentAge ?? null, baseYear: state.canonical?.baseYear ?? new Date().getFullYear() }}
      onEdit={() => begin(item.id)} onDone={() => setEditing(null)} onCancel={() => {
        clearDrafts(item.id)
        // The card restores its opening item first. Restore its answer provenance too.
        useStore.setState(current => {
          const answerMeta = { ...current.answerMeta }
          if (openingMeta.current) answerMeta[field] = openingMeta.current
          else delete answerMeta[field]
          const questionAnswers = { ...current.questionAnswers }
          if (openingChoice.current === undefined) delete questionAnswers[postFirePage(kind)]
          else questionAnswers[postFirePage(kind)] = openingChoice.current
          return { answerMeta, questionAnswers }
        })
        setEditing(null)
      }}
      onChange={next => { const current = useStore.getState(); current.editGuidedPostFire(kind, (current.inputs[field] ?? []).map(value => value.id === item.id ? next : value)) }}
      drafts={Object.fromEntries(Object.entries(state.draftByField).filter(([key]) => key.startsWith(`${field}.${item.id}.`)).map(([key, value]) => [key.slice(`${field}.${item.id}.`.length), value]))}
      onDraftChange={(key, raw) => {
        useStore.setState(current => {
          const draftByField = { ...current.draftByField }, path = `${field}.${item.id}.${key}`
          if (raw === undefined) delete draftByField[path]; else draftByField[path] = raw
          return { draftByField }
        })
        const current = useStore.getState()
        current.editGuidedPostFire(kind, current.inputs[field] ?? [])
      }}
      onRemove={() => { clearDrafts(item.id); state.editGuidedPostFire(kind, items.filter(value => value.id !== item.id)); if (editing === item.id) setEditing(null); track('post_fire_item_remove', { kind }) }}
      onModeChange={mode => track('post_fire_schedule_mode', { kind, mode })}
    />)}</div>
    <Button className="add-item" disabled={items.length >= POST_FIRE_LIMITS.items} onClick={event => {
      if (!canLeave()) return
      openingMeta.current = structuredClone(state.answerMeta[field])
      openingChoice.current = state.questionAnswers[postFirePage(kind)]
      const id = state.addPostFireItem(kind, t(`postFire.default.${kind}`, { n: items.length + 1 }))
      if (!id) return
      const current = useStore.getState()
      current.editGuidedPostFire(kind, current.inputs[field] ?? [])
      setOpener(event.currentTarget); setEditing(id); track('post_fire_item_add', { kind })
    }}>{t(`postFire.add.${kind}`)}</Button>
    {items.length >= POST_FIRE_LIMITS.items && <p className="hint">{t('postFire.limit')}</p>}
    {issues.filter(issue => issue.field === field).map((issue, index) => <p key={index} className={`field-issue ${issue.severity}`}>{t(issue.key, issue.params)}</p>)}
  </div>
}
