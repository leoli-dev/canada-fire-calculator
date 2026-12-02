import { create } from 'zustand'
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware'
import type { AccountType, AssetMix, Child, Fhsa, Inputs, LockedRetirement, Partner, Pension, PensionBenefitRewrite } from './engine'
import { blendedReturn, blendedVolatility, provenanceForTypedAmount, refreshPensionProvenanceReport } from './engine'
import { track, trackOnce } from './analytics'
import type { InputsV2 } from './engine/model'
import { completeCanonicalFacts, migratePersistedPlan, refreshCanonicalFromLegacy } from './engine/migration'
import { assertCanonicalPlan, assertLegacyInputs } from './engine/modelValidation'
import { allocatePostFireId, createPostFireExpense, createPostFireIncome, POST_FIRE_LIMITS, postFireCopyDifferences } from './engine/postFireCashFlows'
import { applyBenefitAnswerMeta, changeAccountPresence, changeIntent, editField, reconcileDirectFields, setBudgetChoice as applyBudgetChoice, writtenBenefitFields, type BudgetChoice, type RewrittenBenefitField } from './forms/planCommands'
import type { SharedFieldId } from './forms/fieldRegistry'
import { postFireField, postFirePage, postFireStatus, prunePostFireDrafts, pruneEditedPostFireDrafts, type PostFireKind } from './guided/postFire'
import { answersForPartnerCreation } from './forms/partnerAnswerMeta'

export const DEFAULT_PARTNER: Partner = {
  currentAge: 35,
  cppStartAge: 65,
  cppAnnualAt65: 10000,
  oasStartAge: 65,
  oasAnnualAt65: 8700,
}

export const DEFAULT_PENSION: Pension = {
  annualAmount: 30000,
  startAge: 60,
  indexation: 1,
  bridgeAnnual: 0,
}

export const MIX_PRESETS: Record<string, AssetMix> = {
  allStocks: { stocks: 1, bonds: 0, gic: 0, cash: 0 },
  aggressive: { stocks: 0.8, bonds: 0.2, gic: 0, cash: 0 },
  balanced: { stocks: 0.6, bonds: 0.4, gic: 0, cash: 0 },
  conservative: { stocks: 0.4, bonds: 0.5, gic: 0.1, cash: 0 },
  gic: { stocks: 0, bonds: 0, gic: 1, cash: 0 },
}

export const DEFAULT_INPUTS: Inputs = {
  currentAge: 35,
  fireAge: 45,
  lifeExpectancy: 90,
  province: 'ON',
  annualSavings: 40000,
  // BE-13 A: an unrecorded working-period spending is `null`, not a guess from
  // the retirement figure.
  budgetWorkingSpending: null,
  savingsSplit: { tfsa: 0.15, rrsp: 0.45, nonReg: 0.4 },
  retirementSpending: 50000,
  returns: { tfsa: 0.043, rrsp: 0.043, nonReg: 0.043 },
  fees: 0.002,
  nonRegDistributionYield: 0.02,
  accumulationMarginalRate: 0.35,
  volatilities: { tfsa: 0.12, rrsp: 0.12, nonReg: 0.12 },
  balances: { tfsa: 100000, rrsp: 200000, nonReg: 100000 },
  nonRegBook: 80000,
  cppStartAge: 65,
  cppAnnualAt65: 10000,
  oasStartAge: 65,
  oasAnnualAt65: 8700,
  strategy: 'meltdownPaced',
  goal: 'legacy',
  inflation: 0.021,
  fireTargetAssets: 1000000,
  partner: null,
  principalResidence: null,
  investmentProperties: [],
  fhsa: null,
}

export const DEFAULT_INVESTMENT_PROPERTY = {
  value: 500000,
  acb: 400000,
  appreciation: 0.02,
  sellAtAge: null,
  annualRent: 0,
}

export const DEFAULT_FHSA: Fhsa = {
  balance: 0,
  annualContribution: 8000,
  openedYearsAgo: 0,
}

export const DEFAULT_LOCKED_RETIREMENT: LockedRetirement = {
  balance: 0,
  employeeContribution: 0,
  employerContribution: 0,
  accessibleAge: 55,
  jurisdiction: 'ON',
  owner: 'self',
}

export const DEFAULT_CHILD: Child = { age: 5 }

export const WORKSHEET_KEYS = [
  'wsHousing',
  'wsUtilities',
  'wsGroceries',
  'wsTransport',
  'wsHealth',
  'wsTravel',
  'wsEntertainment',
  'wsOther',
] as const

const DEFAULT_WORKSHEET: Record<string, number> = Object.fromEntries(
  WORKSHEET_KEYS.map((k) => [k, 0]),
)

export type DisplayMode = 'real' | 'nominal'
export type EntryMode = 'guided' | 'professional'
export type GuidedView = 'questionnaire' | 'review' | 'results'
export type LegacyPreference = 'undecided' | 'none' | 'maxRemaining' | 'minimumAmount' | 'lifetimeGifts'
export type SpendingPreference = 'undecided' | 'maintain' | 'exploreCeiling'
export interface PlanningIntent {
  beneficiaries: string[]
  legacyPreference: LegacyPreference
  spendingPreference: SpendingPreference
  understandingAcknowledged: boolean
  confirmedIntentRevision: number | null
}
const DEFAULT_PLANNING_INTENT: PlanningIntent = {
  beneficiaries: ['self'],
  legacyPreference: 'undecided',
  spendingPreference: 'undecided',
  understandingAcknowledged: false,
  confirmedIntentRevision: null,
}
export type AnswerStatus = 'confirmed' | 'estimated' | 'unknown' | 'notApplicable'
export type AnswerOrigin = 'user' | 'default' | 'legacy' | 'example'
export interface AnswerMeta {
  status: AnswerStatus
  origin: AnswerOrigin
  updatedAt: string
  assumptionValue?: number
}

const LEGACY_META_FIELDS = [
  'goal', 'currentAge', 'fireAge', 'lifeExpectancy', 'province', 'household', 'annualSavings',
  'retirementSpending', 'balances.tfsa', 'balances.rrsp', 'balances.nonReg',
  'nonRegBook', 'housingMode', 'cppStartAge', 'cppAnnualAt65', 'oasStartAge', 'oasAnnualAt65',
]

function legacyAnswerMeta(): Record<string, AnswerMeta> {
  const updatedAt = new Date().toISOString()
  return Object.fromEntries(LEGACY_META_FIELDS.map((field) => [field, {
    status: 'estimated' as const,
    origin: 'legacy' as const,
    updatedAt,
  }]))
}

interface Store {
  canonical: InputsV2 | null
  scenarioACanonical: InputsV2 | null
  draftByField: Record<string, string>
  inputs: Inputs
  displayMode: DisplayMode
  entryMode: EntryMode
  activeStep: number
  visitedSteps: number[]
  activePageId: string
  guidedView: GuidedView
  questionAnswers: Record<string, string | boolean | string[]>
  planningIntent: PlanningIntent
  inputRevision: number
  /** Transient editor boundary, changed only by whole-plan replacement. */
  planEpoch: number
  /** Lifetime ID reservations; never rewound by Scenario A or reset. */
  postFireReservedIds: string[]
  resultRevision: number | null
  answerMeta: Record<string, AnswerMeta>
  scenarioAAnswerMeta: Record<string, AnswerMeta> | null
  scenarioAPostFireChoices?: Record<string, string | boolean | string[]> | null
  mixPresets: Record<AccountType, string>
  worksheet: Record<string, number>
  scenarioA: Inputs | null
  set: (patch: Partial<Inputs>) => void
  editGuidedPostFire: (kind: PostFireKind, items: NonNullable<Inputs['postFireIncomes']> | NonNullable<Inputs['postFireExpenses']>, choice?: 'yes' | 'no' | 'unknown', mode?: 'edit' | 'choice') => void
  addPostFireItem: (kind: 'income' | 'expense', name: string) => string | null
  editSharedField: (field: SharedFieldId, raw: string, unit?: 'canonical' | 'monthly', origin?: AnswerOrigin) => void
  setBudgetChoice: (choice: BudgetChoice) => void
  setAccountPresence: (account: 'tfsa' | 'rrsp' | 'nonReg', present: boolean) => void
  commitPlan: (transaction: { inputs: Inputs; canonical: InputsV2; answerMeta: Record<string, AnswerMeta>; draftByField: Record<string, string>; questionAnswers?: Record<string, string | boolean | string[]> }) => void
  setDisplayMode: (m: DisplayMode) => void
  setEntryMode: (m: EntryMode) => void
  setActiveStep: (step: number) => void
  setActivePage: (pageId: string) => void
  setGuidedView: (view: GuidedView) => void
  setQuestionAnswer: (questionId: string, value: string | boolean | string[]) => void
  setPlanningIntent: (patch: Partial<PlanningIntent>) => void
  setGoalFromProfessional: (goal: 'legacy' | 'dieWithZero') => void
  generateGuidedResults: () => void
  markAnswers: (fields: string[], status: AnswerStatus, origin?: AnswerOrigin) => void
  applyMixPreset: (account: AccountType, preset: string) => void
  setWorksheet: (key: string, value: number) => void
  saveScenarioA: () => void
  restoreScenarioA: () => void
  clearScenarioA: () => void
  reset: () => void
}


const BACKUP_KEY = 'fire-inputs:pre-v11-backup'
type LegacyInputs = Partial<Inputs> & { withdrawalOrder?: string[]; investmentProperty?: typeof DEFAULT_INVESTMENT_PROPERTY | null }
function hydrateLegacyInputs(raw: unknown): Inputs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid legacy inputs')
  const input = raw as LegacyInputs
  const strategy = input.strategy ?? (input.withdrawalOrder?.[0] === 'tfsa' ? 'tfsaFirst' : input.withdrawalOrder?.[0] === 'nonReg' ? 'nonRegFirst' : 'meltdownPaced')
  const investmentProperties = input.investmentProperties ?? (input.investmentProperty ? [{ ...input.investmentProperty }] : [])
  const { withdrawalOrder: _wo, investmentProperty: _ip, ...rest } = input
  // The legacy adapter needs a finite scalar, but an absent ACB is no fact.
  // Use a neutral placeholder only behind the unknown draft/canonical gate;
  // never inherit the example plan's $80,000 basis for a saved holding.
  return { ...DEFAULT_INPUTS, ...rest, nonRegBook: legacyBasisMissing(raw) ? 0 : rest.nonRegBook as number,
    strategy, investmentProperties }
}
function legacyBasisMissing(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && !Object.prototype.hasOwnProperty.call(raw, 'nonRegBook')
}
function migrateLegacyStoredPlan(raw: unknown, version: number): InputsV2 {
  const plan = migratePersistedPlan({ inputs: hydrateLegacyInputs(raw) }, version, new Date().getFullYear())
  if (legacyBasisMissing(raw)) {
    const account = plan.accounts.find(item => item.kind === 'nonReg')
    if (account) {
      account.acb = { status: 'unknown', reason: 'basis not supplied in saved plan' }
      account.provenance.acb = { origin: 'unknown', sourceYear: null }
    }
  }
  return plan
}
function migratedBasisMeta(raw: unknown, prior?: Record<string, AnswerMeta>): Record<string, AnswerMeta> {
  const meta = { ...legacyAnswerMeta(), ...prior }
  if (legacyBasisMissing(raw)) meta.nonRegBook = { status: 'unknown', origin: 'legacy', updatedAt: new Date().toISOString() }
  return meta
}
let storageReadOnlyReason: 'futureVersion' | 'corrupt' | 'migrationFailed' | null = null
export const getStorageReadOnlyReason = () => storageReadOnlyReason
// FE-48: with site data blocked, even reading localStorage throws. The plan
// then works for the session and says it is not being saved, instead of the
// page failing to start.
let storageUnavailable = false
export const isStorageUnavailable = () => storageUnavailable
function readStorage(name: string): string | null {
  try { return localStorage.getItem(name) } catch { storageUnavailable = true; return null }
}
export function downloadStoredPlan() {
  const original = readStorage('fire-inputs') ?? readStorage('fire-inputs:pre-v11-backup')
  if (original === null) return
  const url = URL.createObjectURL(new Blob([original], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'fire-plan-original.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
const planStorage: PersistStorage<Omit<Store, 'planEpoch'>> = {
  getItem(name) {
    const original = readStorage(name)
    if (original === null) return null
    try {
      const parsed = JSON.parse(original) as StorageValue<Store>
      if (!parsed || typeof parsed !== 'object' || !('state' in parsed) || typeof parsed.version !== 'number') throw new Error('Invalid persisted envelope')
      if (parsed.version > 11) { storageReadOnlyReason = 'futureVersion'; return null }
      const prior = parsed.state as Store
      const currentInputs = hydrateLegacyInputs(prior.inputs)
      assertLegacyInputs(currentInputs)
      const migratedCurrent = migrateLegacyStoredPlan(prior.inputs, Math.min(parsed.version, 10))
      assertCanonicalPlan(migratedCurrent)
      if (prior.scenarioA !== null && prior.scenarioA !== undefined) {
        const scenarioInputs = hydrateLegacyInputs(prior.scenarioA)
        assertLegacyInputs(scenarioInputs)
        const migratedScenarioA = migrateLegacyStoredPlan(prior.scenarioA, Math.min(parsed.version, 10))
        assertCanonicalPlan(migratedScenarioA)
      }
      if (parsed.version === 11) {
        if (prior.canonical != null) {
          prior.canonical = completeCanonicalFacts(prior.canonical, currentInputs)
          assertCanonicalPlan(prior.canonical)
          // Neither persisted copy is authoritative when recorded money differs.
          // Reject before hydration permits any edit to rewrite the original bytes.
          if (postFireCopyDifferences(currentInputs, prior.canonical.legacyProjection).length)
            throw new Error('Conflicting saved post FIRE cash flows')
        }
        if (prior.scenarioACanonical != null) {
          const scenarioInputs = hydrateLegacyInputs(prior.scenarioA)
          assertLegacyInputs(scenarioInputs)
          prior.scenarioACanonical = completeCanonicalFacts(prior.scenarioACanonical, scenarioInputs)
          assertCanonicalPlan(prior.scenarioACanonical)
          if (postFireCopyDifferences(scenarioInputs, prior.scenarioACanonical.legacyProjection).length)
            throw new Error('Conflicting saved Scenario A post FIRE cash flows')
        }
      }
      if (parsed.version < 11) {
        // The full envelope has been validated before any backup or upgraded write.
        // Write-once original bytes. If this fails, hydration aborts without replacing the plan.
        if (localStorage.getItem(BACKUP_KEY) === null) localStorage.setItem(BACKUP_KEY, original)
      }
      return parsed
    } catch {
      if (!storageReadOnlyReason) storageReadOnlyReason = 'corrupt'
      return null
    }
  },
  setItem(name, value) {
    if (storageReadOnlyReason || storageUnavailable) return
    try { localStorage.setItem(name, JSON.stringify(value)) }
    catch { storageReadOnlyReason = 'migrationFailed' }
  },
  removeItem(name) {
    if (storageReadOnlyReason || storageUnavailable) return
    try { localStorage.removeItem(name) } catch { storageUnavailable = true }
  },
}

function reservePostFireIds(reserved: readonly string[], ...plans: (Inputs | null | undefined)[]): string[] {
  return [...new Set([...reserved, ...plans.flatMap(inputs => [...(inputs?.postFireIncomes ?? []), ...(inputs?.postFireExpenses ?? [])].map(item => item.id))])]
}

function reconcileLegacyInputs(state: Store, inputs: Inputs) {
  const canonical = refreshCanonicalFromLegacy(state.canonical, inputs)
  return {
    inputs: canonical.legacyProjection,
    draftByField: prunePostFireDrafts(state.draftByField, canonical.legacyProjection),
    canonical,
    inputRevision: state.inputRevision + 1,
    resultRevision: null,
  }
}

/** What one `store.set` did to the recorded benefit amounts. */
interface PensionProvenanceEdit {
  inputs: Inputs
  /** The amount boxes this patch wrote, whatever provenance they ended with. */
  written: RewrittenBenefitField[]
  /** The amounts the dependency pass re-derived because a premise moved. */
  rewritten: PensionBenefitRewrite[]
}

/**
 * BE-39 A. Invalidate the CPP/QPP and OAS figures whose premise the edit just
 * moved. It has to run here: `store.set` only shallow-merges a patch, so before
 * this a stale `cppWork` survived a `fireAge` change untouched. A patch that
 * carries an explicit provenance record wins (the estimator's Apply, the source
 * control, a re-confirm); a patch that names an amount with no provenance is a
 * manual fact; anything else keeps the recorded source. Only an estimator
 * amount is ever rewritten, and only the pass itself says so.
 */
function applyPensionProvenance(state: Inputs, inputs: Inputs, patch: Partial<Inputs>): PensionProvenanceEdit {
  const partnerPatched = patch.partner
  const selfPatch = { ...patch }
  delete selfPatch.partner
  const withSelf: Inputs = { ...inputs }
  // A patch that *names* an amount without carrying a provenance record is a
  // direct user edit. It must never be silently reverted: an estimator value is
  // adopted as a manual fact, a statement/manual entry keeps its recorded
  // source (which the dependency pass then leaves alone anyway). The decision is
  // the presence of the amount directive, never a before/after value diff — a
  // re-typed figure equal to the current one is still the user's answer. The
  // amount boxes also send the source typing implies (`typedAmountSource`), so
  // this is the fallback for callers that write the number alone.
  const typedSource = (recorded: Inputs['cppAmountSource']) => provenanceForTypedAmount(recorded) ?? undefined
  if (selfPatch.cppAmountSource === undefined && selfPatch.cppAnnualAt65 !== undefined)
    withSelf.cppAmountSource = typedSource(state.cppAmountSource) ?? state.cppAmountSource
  if (selfPatch.oasAmountSource === undefined && selfPatch.oasAnnualAt65 !== undefined)
    withSelf.oasAmountSource = typedSource(state.oasAmountSource) ?? state.oasAmountSource
  // A partner patch is a whole-record replacement (the UI spreads the current
  // partner and overrides one key), so an unchanged provenance reference is not
  // a directive — only a *different* object records a deliberate source change.
  // The amount boxes therefore send the source a typed figure implies; the
  // value fallback below only serves raw callers that override the number alone
  // (it cannot see a re-typed identical number, so the metadata label reads the
  // plan's resolved provenance rather than assuming the user owns the write).
  if (partnerPatched && inputs.partner) {
    const before = state.partner
    const partner = { ...inputs.partner }
    const sourceDirective = (patched: Inputs['cppAmountSource'], recorded: Inputs['cppAmountSource']) =>
      patched !== undefined && patched !== recorded
    if (!sourceDirective(partnerPatched.cppAmountSource, before?.cppAmountSource) && before &&
        partner.cppAnnualAt65 !== before.cppAnnualAt65)
      partner.cppAmountSource = typedSource(before.cppAmountSource) ?? before.cppAmountSource
    if (!sourceDirective(partnerPatched.oasAmountSource, before?.oasAmountSource) && before &&
        partner.oasAnnualAt65 !== before.oasAnnualAt65)
      partner.oasAmountSource = typedSource(before.oasAmountSource) ?? before.oasAmountSource
    withSelf.partner = partner
  }
  // The dependency pass runs after the source is decided, so a manual edit is
  // never re-priced and an estimator edit is made coherent with the new age.
  // It reports what it rewrote; `written` is what this patch wrote directly.
  const refreshed = refreshPensionProvenanceReport(withSelf)
  return {
    inputs: refreshed.inputs,
    written: writtenBenefitFields(state, patch),
    rewritten: refreshed.rewritten,
  }
}

/**
 * BE-39 A: the rewritten-amount bookkeeping lives in `planCommands`
 * (`applyBenefitAnswerMeta`), so `store.set` and the field registry's
 * `editField` apply exactly the same rule to `answerMeta`.
 */

export const useStore = create<Store>()(
  persist(
    (set) => ({
      canonical: null,
      scenarioACanonical: null,
      draftByField: {},
      inputs: DEFAULT_INPUTS,
      displayMode: 'real',
      entryMode: 'guided',
      activeStep: 1,
      visitedSteps: [1],
      activePageId: 'family.people',
      guidedView: 'questionnaire',
      questionAnswers: {},
      planningIntent: structuredClone(DEFAULT_PLANNING_INTENT),
      inputRevision: 0,
      planEpoch: 0,
      postFireReservedIds: [],
      resultRevision: null,
      answerMeta: {},
      scenarioAAnswerMeta: null,
      mixPresets: { tfsa: 'allStocks', rrsp: 'allStocks', nonReg: 'allStocks' },
      worksheet: DEFAULT_WORKSHEET,
      scenarioA: null,
      editGuidedPostFire: (kind, items, choice = items.length ? 'yes' : 'no', mode = 'edit') => set(s => {
        const field = postFireField(kind)
        const inputs = { ...s.inputs, [field]: items }
        const status = choice === 'no' ? 'notApplicable' : choice === 'unknown' || Object.keys(s.draftByField).some(key => key.startsWith(`${field}.`)) ? 'unknown' : postFireStatus(inputs, kind, { status: mode === 'choice' ? 'estimated' : 'confirmed', origin: 'user', updatedAt: '' })
        return { ...reconcileLegacyInputs(s, inputs),
          ...(choice === 'no' ? { draftByField: Object.fromEntries(Object.entries(s.draftByField).filter(([key]) => !key.startsWith(`${field}.`))) } : {}),
          questionAnswers: { ...s.questionAnswers, [postFirePage(kind)]: choice },
          answerMeta: { ...s.answerMeta, [field]: { status, origin: 'user', updatedAt: new Date().toISOString() } },
        }
      }),
      addPostFireItem: (kind, name) => {
        trackOnce('adjust_inputs')
        let id: string | null = null
        set(s => {
          const field = kind === 'income' ? 'postFireIncomes' : 'postFireExpenses'
          const items = s.inputs[field] ?? []
          if (items.length >= POST_FIRE_LIMITS.items) return {}
          const reserved = [...s.postFireReservedIds, ...[s.scenarioA, s.canonical?.legacyProjection, s.scenarioACanonical?.legacyProjection]
            .flatMap(inputs => [...(inputs?.postFireIncomes ?? []), ...(inputs?.postFireExpenses ?? [])].map(item => item.id))]
          const allocated = allocatePostFireId(kind === 'income' ? 'pfi' : 'pfe', s.inputs, reserved)
          id = allocated
          const item = kind === 'income' ? createPostFireIncome(s.inputs, name, id) : createPostFireExpense(s.inputs, name, id)
          return { ...reconcileLegacyInputs(s, { ...s.inputs, [field]: [...items, item] }), postFireReservedIds: [...new Set([...reserved, id])], questionAnswers: { ...s.questionAnswers, [postFirePage(kind)]: 'yes' } }
        })
        return id
      },
      set: (patch) => {
        trackOnce('adjust_inputs')
        set((s) => {
          const oldLocked = s.inputs.lockedRetirement
          const newLocked = patch.lockedRetirement
          const ownerChanged = newLocked !== undefined &&
            (Boolean(oldLocked) !== Boolean(newLocked) ||
              (!!oldLocked && !!newLocked && oldLocked.owner !== newLocked.owner))
          const householdChanged = patch.partner !== undefined && Boolean(s.inputs.partner) !== Boolean(patch.partner)
          const ownerAnswer = s.answerMeta['lockedRetirement.owner']
          const merged = { ...s.inputs, ...patch }
          // BE-39 A: record what changed the benefit amount, then invalidate
          // anything whose retirement-age premise the edit moved. The metadata
          // reacts to the pass's own rewrite report plus the amounts this patch
          // wrote directly — never to a before/after value diff.
          const provenance = applyPensionProvenance(s.inputs, merged, patch)
          const reconciled = reconcileLegacyInputs(s, provenance.inputs)
          const shared = reconcileDirectFields(s, patch, reconciled.inputs)
          const answerMeta = answersForPartnerCreation(s, reconciled.canonical, applyBenefitAnswerMeta(
            shared.answerMeta, provenance.rewritten, provenance.written, reconciled.inputs,
          ))
          return {
            ...reconciled,
            postFireReservedIds: reservePostFireIds(s.postFireReservedIds, s.inputs, reconciled.inputs, s.scenarioA),
            draftByField: pruneEditedPostFireDrafts(shared.draftByField, s.inputs, reconciled.inputs),
            questionAnswers: { ...(shared.questionAnswers ?? s.questionAnswers), ...(patch.postFireIncomes ? { [postFirePage('income')]: patch.postFireIncomes.length ? 'yes' : 'no' } : {}), ...(patch.postFireExpenses ? { [postFirePage('expense')]: patch.postFireExpenses.length ? 'yes' : 'no' } : {}) },
            answerMeta: (ownerChanged || householdChanged) && ownerAnswer
              ? { ...answerMeta, 'lockedRetirement.owner': { ...ownerAnswer, status: 'unknown' as const, updatedAt: new Date().toISOString() } }
              : answerMeta,
          }
        })
      },
      editSharedField: (field, raw, unit = 'canonical', origin = 'user') => {
        trackOnce('adjust_inputs')
        set((s) => editField(s, field, raw, unit, origin))
      },
      // BE-13 A. A budget answer is a recorded financial fact, not a display
      // preference, so it goes through one command that rewrites canonical and
      // never through a raw `set` that would drop the previous facts.
      setBudgetChoice: (choice) => {
        track('budget_choice', { kind: choice.kind })
        set((s) => applyBudgetChoice(s, choice))
      },
      setAccountPresence: (account, present) => {
        trackOnce('adjust_inputs')
        set((s) => changeAccountPresence(s, account, present))
      },
      commitPlan: ({ inputs, canonical, answerMeta, draftByField, questionAnswers }) => set((s) => ({
        inputs, canonical, answerMeta, draftByField,
        postFireReservedIds: reservePostFireIds(s.postFireReservedIds, s.inputs, inputs, s.scenarioA),
        questionAnswers: questionAnswers ?? s.questionAnswers,
        inputRevision: s.inputRevision + 1, resultRevision: null,
      })),
      setDisplayMode: (m) => {
        track('display_mode_change', { mode: m })
        set({ displayMode: m })
      },
      setEntryMode: (m) => {
        track('mode_change', { mode: m })
        set({ entryMode: m })
      },
      setActiveStep: (step) =>
        set((s) => ({
          activeStep: Math.max(1, Math.min(7, step)),
          visitedSteps: s.visitedSteps.includes(step)
            ? s.visitedSteps
            : [...s.visitedSteps, step],
        })),
      setActivePage: (activePageId) => set({ activePageId, guidedView: 'questionnaire' }),
      setGuidedView: (guidedView) => set({ guidedView }),
      setQuestionAnswer: (questionId, value) =>
        set((s) => ({ questionAnswers: { ...s.questionAnswers, [questionId]: value } })),
      setPlanningIntent: (patch) => set((s) => changeIntent(s, patch)),
      setGoalFromProfessional: (goal) => set((s) => changeIntent(s, {
        spendingPreference: goal === 'dieWithZero' ? 'exploreCeiling' : 'maintain',
        understandingAcknowledged: false,
      })),
      generateGuidedResults: () => set((s) => ({ guidedView: 'results', resultRevision: s.inputRevision })),
      markAnswers: (fields, status, origin = 'user') =>
        set((s) => {
          const updatedAt = new Date().toISOString()
          const answerMeta = { ...s.answerMeta }
          fields.forEach((field) => {
            answerMeta[field] = { status, origin, updatedAt }
          })
          return { answerMeta }
        }),
      applyMixPreset: (account, preset) => {
        track('asset_mix_change', { account, preset })
        set((s) => {
          const mix = MIX_PRESETS[preset]
          if (!mix) return { mixPresets: { ...s.mixPresets, [account]: preset } }
          const inputs = {
            ...s.inputs,
            returns: { ...s.inputs.returns, [account]: blendedReturn(mix) },
            volatilities: {
              ...(s.inputs.volatilities ?? DEFAULT_INPUTS.volatilities!),
              [account]: blendedVolatility(mix),
            },
          }
          return {
            mixPresets: { ...s.mixPresets, [account]: preset },
            ...reconcileLegacyInputs(s, inputs),
          }
        })
      },
      setWorksheet: (key, value) =>
        set((s) => ({
          worksheet: { ...s.worksheet, [key]: value },
          inputRevision: s.inputRevision + 1,
          resultRevision: null,
        })),
      saveScenarioA: () => {
        track('scenario_save')
        set((s) => {
          const canonical = s.canonical ?? refreshCanonicalFromLegacy(null, s.inputs)
          assertCanonicalPlan(canonical)
          return {
            canonical,
            scenarioA: structuredClone(s.inputs),
            scenarioACanonical: structuredClone(canonical),
            scenarioAAnswerMeta: structuredClone(s.answerMeta),
            scenarioAPostFireChoices: Object.fromEntries(Object.entries(s.questionAnswers).filter(([key]) => key === postFirePage('income') || key === postFirePage('expense'))),
          }
        })
      },
      restoreScenarioA: () => {
        track('scenario_restore')
        set((s) => (s.scenarioA ? {
          planEpoch: s.planEpoch + 1,
          postFireReservedIds: reservePostFireIds(s.postFireReservedIds, s.inputs, s.scenarioA),
          inputs: structuredClone(s.scenarioA),
          canonical: structuredClone(s.scenarioACanonical ?? migratePersistedPlan({ inputs: s.scenarioA }, 10, new Date().getFullYear())),
          answerMeta: structuredClone(s.scenarioAAnswerMeta ?? legacyAnswerMeta()),
          questionAnswers: {
            ...Object.fromEntries(Object.entries(s.questionAnswers).filter(([key]) => key !== postFirePage('income') && key !== postFirePage('expense'))),
            ...(s.scenarioAPostFireChoices ?? Object.fromEntries((['income', 'expense'] as const).flatMap(kind => {
              const status = s.scenarioAAnswerMeta?.[postFireField(kind)]?.status
              const choice = status === 'unknown' ? 'unknown' : s.scenarioA?.[postFireField(kind)]?.length ? 'yes' : status === 'notApplicable' ? 'no' : undefined
              return choice ? [[postFirePage(kind), choice]] : []
            }))),
          },
          draftByField: s.scenarioAAnswerMeta?.nonRegBook?.status === 'unknown'
            ? { nonRegBook: '' } : {} as Record<string, string>,
          inputRevision: s.inputRevision + 1,
          resultRevision: null,
        } : {}))
      },
      clearScenarioA: () => {
        track('scenario_clear')
        set({ scenarioA: null, scenarioACanonical: null, scenarioAAnswerMeta: null, scenarioAPostFireChoices: null })
      },
      // FE-21: one reset for both entry modes, run only after the user confirms.
      // It clears every financial input (Scenario A included) and the pre-v11
      // backup, and moves the revision forward so no earlier result or worker
      // reply can be shown for the blank plan. Language, entry mode and the
      // display unit are preferences, not plan data, so they stay.
      reset: () => {
        track('reset_inputs')
        try { localStorage.removeItem(BACKUP_KEY) } catch { /* storage unavailable */ }
        set((s) => ({
          planEpoch: s.planEpoch + 1,
          postFireReservedIds: reservePostFireIds(s.postFireReservedIds, s.inputs, s.scenarioA),
          inputs: DEFAULT_INPUTS,
          canonical: null,
          scenarioA: null,
          scenarioAAnswerMeta: null,
          scenarioAPostFireChoices: null,
          scenarioACanonical: null,
          draftByField: {},
          worksheet: DEFAULT_WORKSHEET,
          mixPresets: { tfsa: 'allStocks', rrsp: 'allStocks', nonReg: 'allStocks' },
          activeStep: 1,
          visitedSteps: [1],
          activePageId: 'family.people',
          guidedView: 'questionnaire',
          questionAnswers: {},
          planningIntent: structuredClone(DEFAULT_PLANNING_INTENT),
          inputRevision: s.inputRevision + 1,
          resultRevision: null,
          answerMeta: {},
        }))
      },
    }),
    {
      name: 'fire-inputs',
      // v11 adds canonical schema v2 beside the temporary legacy projection adapter.
      version: 11,
      partialize: ({ planEpoch: _planEpoch, ...state }) => state,
      storage: planStorage,
      // pass old state through untouched — field mapping happens in merge;
      // without this, a version bump silently discards the user's data
      migrate: (state, version) => {
        const previous = state as Partial<Store>
        // Existing users retain the dense form they already know. Fresh stores
        // use the guided default declared above.
        if (version < 10) {
          const legacyPageByStep = [
            'family.people', 'saving.amount', 'assets.identify', 'home.situation',
            'spending.total', 'benefits.self', 'intent.legacy',
          ]
          const canonical = migrateLegacyStoredPlan(previous.inputs, version)
          const scenarioACanonical = previous.scenarioA ? migrateLegacyStoredPlan(previous.scenarioA, version) : null
          return {
            ...previous,
            inputs: canonical.legacyProjection,
            scenarioA: scenarioACanonical?.legacyProjection ?? null,
            canonical,
            scenarioACanonical,
            draftByField: legacyBasisMissing(previous.inputs) ? { nonRegBook: '' } : {},
            entryMode: version < 7 ? 'professional' : previous.entryMode,
            activeStep: previous.activeStep ?? 1,
            visitedSteps: previous.visitedSteps ?? [1],
            activePageId: legacyPageByStep[(previous.activeStep ?? 1) - 1] ?? 'family.people',
            guidedView: previous.activeStep === 7 ? 'review' : 'questionnaire',
            questionAnswers: {},
            planningIntent: structuredClone(DEFAULT_PLANNING_INTENT),
            inputRevision: 0,
            resultRevision: null,
            answerMeta: migratedBasisMeta(previous.inputs),
            scenarioAAnswerMeta: previous.scenarioA ? migratedBasisMeta(previous.scenarioA) : null,
          } as Store
        }
        if (version === 10) {
          const canonical = migrateLegacyStoredPlan(previous.inputs, version)
          const scenarioACanonical = previous.scenarioA ? migrateLegacyStoredPlan(previous.scenarioA, version) : null
          return {
          ...previous,
          inputs: canonical.legacyProjection,
          scenarioA: scenarioACanonical?.legacyProjection ?? null,
          canonical,
          scenarioACanonical,
          draftByField: legacyBasisMissing(previous.inputs) ? { nonRegBook: '' } : {},
          answerMeta: migratedBasisMeta(previous.inputs, previous.answerMeta),
          scenarioAAnswerMeta: previous.scenarioA ? migratedBasisMeta(previous.scenarioA, previous.scenarioAAnswerMeta ?? undefined) : null,
          } as Store
        }
        return state as Store
      },
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Store> & {
          inputs?: Partial<Inputs> & { withdrawalOrder?: string[] }
          scenarioA?: Inputs | null
        }
        const upgrade = (raw: LegacyInputs | null | undefined): Inputs | null => raw ? hydrateLegacyInputs(raw) : null
        return {
          ...current,
          ...p,
          planEpoch: current.planEpoch + 1,
          postFireReservedIds: reservePostFireIds([...current.postFireReservedIds, ...(Array.isArray(p.postFireReservedIds) ? p.postFireReservedIds.filter(id => typeof id === 'string') : [])], current.inputs, p.inputs as Inputs, p.scenarioA, p.canonical?.legacyProjection, p.scenarioACanonical?.legacyProjection),
          canonical: p.canonical ?? null,
          scenarioACanonical: p.scenarioACanonical ?? null,
          draftByField: prunePostFireDrafts(p.draftByField ?? {}, upgrade(p.inputs) ?? DEFAULT_INPUTS),
          inputs: upgrade(p.inputs) ?? DEFAULT_INPUTS,
          scenarioA: upgrade(p.scenarioA as LegacyInputs | null),
          worksheet: { ...DEFAULT_WORKSHEET, ...(p.worksheet ?? {}) },
          mixPresets: { ...current.mixPresets, ...(p.mixPresets ?? {}) },
          entryMode: p.entryMode ?? current.entryMode,
          activeStep: Math.max(1, Math.min(7, p.activeStep ?? current.activeStep)),
          visitedSteps: p.visitedSteps ?? current.visitedSteps,
          activePageId: p.activePageId ?? current.activePageId,
          guidedView: p.guidedView ?? current.guidedView,
          questionAnswers: p.questionAnswers ?? current.questionAnswers,
          planningIntent: p.planningIntent ?? current.planningIntent,
          inputRevision: p.inputRevision ?? current.inputRevision,
          resultRevision: p.resultRevision ?? current.resultRevision,
          answerMeta: p.answerMeta ?? current.answerMeta,
          scenarioAAnswerMeta: p.scenarioAAnswerMeta ?? current.scenarioAAnswerMeta,
          scenarioAPostFireChoices: p.scenarioAPostFireChoices ?? null,
        }
      },
    },
  ),
)
