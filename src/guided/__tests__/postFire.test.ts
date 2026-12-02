import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_INPUTS, DEFAULT_PARTNER, useStore } from '../../store'
import type { Inputs, PostFireIncome } from '../../engine'
import { postFireReviewSummary, guidedRequiredFields } from '../../guidedReview'
import { postFireIssueAffects, postFireStatus, prunePostFireDrafts } from '../postFire'
import { pageById, questionForField, visibleQuestionPages } from '../questionCatalog'
import { createInstance } from 'i18next'
import en from '../../i18n/en.json'
import fr from '../../i18n/fr.json'

const original = useStore.getState()
afterEach(() => useStore.setState(original, true))
const item: PostFireIncome = { id: 'pfi_test1234', name: 'Benefit', owner: 'self', annualAmount: 6000, indexedToInflation: false, taxable: false, schedule: { mode: 'range', fromAge: 60, toAge: 80, everyYears: 4 } }
const inputs: Inputs = { ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 90, inflation: .021, postFireIncomes: [item] }
const meta = (status: 'confirmed' | 'unknown' | 'estimated') => ({ status, origin: 'user' as const, updatedAt: '' })

describe('Guided post-FIRE optional pages', () => {
  it.each(['en', 'fr'])('uses localized singular and plural post-FIRE counts in %s', async lng => {
    const i18n = createInstance()
    await i18n.init({ lng, resources: { en: { translation: en }, fr: { translation: fr } } })
    const word = lng === 'en' ? 'item' : 'élément'
    for (const key of ['postFire.recorded', 'postFire.review.summary', 'postFire.review.clock']) {
      const noun = lng === 'en' && key !== 'postFire.review.summary' ? `recorded ${word}` : word
      expect(i18n.t(key, { count: 1, total: '6000' })).toContain(`1 ${noun}`)
      expect(i18n.t(key, { count: 1, total: '6000' })).not.toContain(`1 ${noun}s`)
      expect(i18n.t(key, { count: 2, total: '6000' })).toContain(`2 ${noun}s`)
    }
  })
  it('visits an empty detail page without making it an answered branch', () => {
    for (const choice of [undefined, 'no', 'unknown']) {
      const answers: Record<string, string> = choice ? { 'income.postFire': choice } : {}
      expect(visibleQuestionPages(DEFAULT_INPUTS, answers, null, 'income.postFire.items').some(page => page.id === 'income.postFire.items')).toBe(true)
      expect(visibleQuestionPages(DEFAULT_INPUTS, answers).some(page => page.id === 'income.postFire.items')).toBe(false)
    }
  })

  it('records absence after the last removal, allowing a later affirmative choice', () => {
    useStore.setState({ inputs, canonical: null, questionAnswers: {}, answerMeta: {}, draftByField: {} })
    useStore.getState().editGuidedPostFire('income', [])
    expect(useStore.getState().questionAnswers['income.postFire']).toBe('no')
    expect(useStore.getState().answerMeta.postFireIncomes.status).toBe('notApplicable')
    expect(useStore.getState().addPostFireItem('income', 'New income')).toBeTruthy()
    expect(useStore.getState().inputs.postFireIncomes).toHaveLength(1)
  })

  it('restores both Scenario A choices and provenance, discarding cross-scenario drafts', () => {
    useStore.setState({ inputs, canonical: null, questionAnswers: { 'income.postFire': 'unknown', 'spending.postFire': 'no' }, answerMeta: { postFireIncomes: meta('unknown') }, draftByField: {} })
    useStore.getState().saveScenarioA()
    useStore.getState().editGuidedPostFire('income', [], 'no')
    useStore.setState({ draftByField: { 'postFireIncomes.other.annualAmount': '' }, questionAnswers: { 'income.postFire': 'no', 'spending.postFire': 'unknown' } })
    useStore.getState().restoreScenarioA()
    expect(useStore.getState().questionAnswers).toEqual({ 'income.postFire': 'unknown', 'spending.postFire': 'no' })
    expect(useStore.getState().answerMeta.postFireIncomes).toEqual(meta('unknown'))
    expect(useStore.getState().inputs.postFireIncomes).toEqual([item])
    expect(useStore.getState().draftByField).toEqual({})
    useStore.setState({ scenarioAPostFireChoices: undefined, questionAnswers: { 'income.postFire': 'no', 'spending.postFire': 'yes' } })
    useStore.getState().restoreScenarioA()
    expect(useStore.getState().questionAnswers).toEqual({ 'income.postFire': 'unknown' })
  })

  it('prunes obsolete modes on hydration and only repairs drafts changed in Professional', () => {
    const prefix = `postFireIncomes.${item.id}.`
    const drafts = { [`${prefix}schedule.fromAge`]: '', [`${prefix}annualAmount`]: '', annualSavings: '' }
    const listed: Inputs = { ...inputs, postFireIncomes: [{ ...item, schedule: { mode: 'list', ages: [60] } }] }
    expect(prunePostFireDrafts(drafts, listed)).toEqual({ [`${prefix}annualAmount`]: '', annualSavings: '' })
    useStore.setState({ inputs, canonical: null, draftByField: drafts })
    useStore.getState().set({ postFireIncomes: [{ ...item, name: 'Renamed' }] })
    expect(useStore.getState().draftByField).toEqual(drafts)
    useStore.getState().set({ postFireIncomes: [{ ...item, annualAmount: 7000, schedule: { mode: 'list', ages: [60] } }] })
    expect(useStore.getState().draftByField).toEqual({ annualSavings: '' })
  })
  it('preserves incoming and unsure data visibility, with direct repair destinations', () => {
    expect(visibleQuestionPages(DEFAULT_INPUTS, {}).some(page => page.id === 'income.postFire.items')).toBe(false)
    expect(visibleQuestionPages(inputs, { 'income.postFire': 'unknown' }).some(page => page.id === 'income.postFire.items')).toBe(true)
    for (const id of ['income.postFire', 'income.postFire.items', 'spending.postFire', 'spending.postFire.items']) expect(pageById(id)?.optional).toBe(true)
    expect(questionForField('postFireIncomes.0.schedule.ages')?.id).toBe('income.postFire.items')
    expect(questionForField('postFireExpenses')?.id).toBe('spending.postFire.items')
    expect(guidedRequiredFields(inputs)).not.toContain('postFireIncomes')
  })

  it('aligns both persisted copies and preserves Professional answer provenance', () => {
    useStore.setState({ inputs, canonical: null, questionAnswers: {}, answerMeta: {}, draftByField: {} })
    useStore.getState().editGuidedPostFire('income', [item])
    expect(useStore.getState().answerMeta.postFireIncomes.status).toBe('confirmed')
    expect(useStore.getState().canonical?.legacyProjection.postFireIncomes).toEqual([item])
    useStore.getState().editGuidedPostFire('income', [item], 'yes', 'choice')
    expect(useStore.getState().answerMeta.postFireIncomes.status).toBe('estimated')
    useStore.getState().editGuidedPostFire('income', [item], 'unknown')
    expect(postFireStatus(inputs, 'income', useStore.getState().answerMeta.postFireIncomes)).toBe('unknown')
    const before = useStore.getState().answerMeta
    useStore.getState().set({ postFireIncomes: [{ ...item, annualAmount: 7000 }] })
    expect(useStore.getState().questionAnswers['income.postFire']).toBe('yes')
    expect(useStore.getState().answerMeta).toEqual(before)
    useStore.getState().editGuidedPostFire('income', [{ ...item, annualAmount: 0 }])
    expect(useStore.getState().answerMeta.postFireIncomes.status).toBe('estimated')
    useStore.getState().editGuidedPostFire('income', [{ ...item, schedule: { mode: 'list', ages: [52, 60] } }])
    expect(useStore.getState().answerMeta.postFireIncomes.status).toBe('unknown')
    useStore.getState().editGuidedPostFire('income', [], 'no')
    expect(useStore.getState().answerMeta.postFireIncomes.status).toBe('notApplicable')
    expect(useStore.getState().canonical?.legacyProjection.postFireIncomes).toEqual([])
  })

  it('uses each occurrence and the engine factor for the reference totals', () => {
    const reference: Inputs = { ...inputs,
      postFireIncomes: [item, { ...item, id: 'rent', annualAmount: 3600, indexedToInflation: true, taxable: true, schedule: { mode: 'range', fromAge: 55, toAge: 75, everyYears: 1 } }],
      postFireExpenses: [{ ...item, id: 'premium', annualAmount: 8400, schedule: { mode: 'range', fromAge: 55, toAge: 64, everyYears: 1 } }, { ...item, id: 'car', annualAmount: 30000, schedule: { mode: 'list', ages: [52, 60, 70, 80] } }],
    }
    const summary = postFireReviewSummary(reference)
    expect(Math.round(summary.incomeReal)).toBe(95503)
    expect(Math.round(summary.expenseReal)).toBe(107262)
    expect(summary.peakAge).toBe(60)
    expect(summary.taxableCount).toBe(1)
  })

  it('prunes a removed item’s Guided draft on the Professional mutation path', () => {
    useStore.setState({ inputs, canonical: null, draftByField: { [`postFireIncomes.${item.id}.annualAmount`]: '', annualSavings: '' } })
    useStore.getState().set({ postFireIncomes: [] })
    expect(useStore.getState().draftByField).toEqual({ annualSavings: '' })
  })

  it('aggregates partner offsets, chooses earliest ties, and has no zero/invalid peak', () => {
    const partner = { ...DEFAULT_PARTNER, currentAge: 39 }
    const plan = { ...inputs, partner, inflation: 0, postFireExpenses: [{ ...item, owner: 'partner' as const, schedule: { mode: 'list' as const, ages: [58, 68] } }, { ...item, id: 'self', schedule: { mode: 'list' as const, ages: [60, 70] } }] }
    expect(postFireReviewSummary(plan)).toMatchObject({ expenseReal: 24000, peakAge: 60 })
    expect(postFireReviewSummary({ ...plan, postFireExpenses: [{ ...item, annualAmount: 0 }] }).peakAge).toBeNull()
    expect(postFireReviewSummary({ ...plan, postFireExpenses: [{ ...item, schedule: { mode: 'list', ages: [52] } }] })).toMatchObject({ expenseReal: 0, peakAge: null })
  })

  it.each(['currentAge', 'fireAge', 'partner.currentAge'])('excludes unresolved %s clocks from affected rows and totals', field => {
    const broken: Inputs = { ...inputs, partner: { ...DEFAULT_PARTNER, currentAge: field === 'partner.currentAge' ? 39.5 : 39 },
      ...(field === 'currentAge' ? { currentAge: 41.5 } : field === 'fireAge' ? { fireAge: 55.5 } : {}),
      postFireIncomes: [{ ...item, owner: 'partner' }], postFireExpenses: [{ ...item }] }
    const clock = { field, key: 'valPostFireClock', severity: 'error' as const }
    expect(postFireIssueAffects(broken, 'income', clock)).toBe(true)
    expect(postFireIssueAffects(broken, 'expense', clock)).toBe(field !== 'partner.currentAge')
    expect(postFireStatus(broken, 'income', meta('confirmed'))).toBe('unknown')
    expect(postFireReviewSummary(broken).incomeReal).toBe(0)
    expect(postFireStatus(inputs, 'income', meta('confirmed'))).toBe('confirmed')
    expect(postFireReviewSummary(inputs).incomeReal).toBeGreaterThan(0)
  })
})
