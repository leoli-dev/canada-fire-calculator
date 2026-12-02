import type { Inputs, ProjectionResult } from './engine'
import type { AnswerMeta } from './store'
import { preparePostFire, validatePostFireCashFlows } from './engine/postFireCashFlows'

/** Each actual occurrence uses the projection's real-value factor and owner clock. */
export function postFireReviewSummary(inputs: Inputs) {
  const invalidClocks = validatePostFireCashFlows(inputs).filter(issue => issue.severity === 'error' && issue.key === 'valPostFireClock')
  const clocksResolved = <T extends { owner: 'self' | 'partner' }>(items: T[]): T[] => items.filter(item =>
    !invalidClocks.some(issue => issue.field !== 'partner.currentAge' || item.owner === 'partner'))
  const valid = { ...inputs, postFireIncomes: clocksResolved(inputs.postFireIncomes ?? []), postFireExpenses: clocksResolved(inputs.postFireExpenses ?? []) }
  const prepared = preparePostFire(valid)
  let incomeReal = 0, expenseReal = 0, peakExpense = 0, peakAge: number | null = null
  for (let t = 0; t <= Math.min(120, inputs.lifeExpectancy - inputs.currentAge); t++) {
    const year = prepared.at(t)
    if (Number.isFinite(year.incomeCash)) incomeReal += year.incomeCash
    if (Number.isFinite(year.expense)) expenseReal += year.expense
    // Earliest household age wins an exact tie; zero/empty data has no peak.
    if (Number.isFinite(year.expense) && year.expense > peakExpense) { peakExpense = year.expense; peakAge = inputs.currentAge + t }
  }
  return { incomeReal, expenseReal, peakAge, taxableCount: valid.postFireIncomes.filter(item => item.taxable).length }
}

export const GUIDED_REQUIRED_FIELDS = [
  'goal', 'currentAge', 'fireAge', 'lifeExpectancy', 'province', 'household',
  'annualSavings', 'balances.tfsa', 'balances.rrsp', 'balances.nonReg',
  'nonRegBook', 'housingMode', 'retirementSpending',
  'cppStartAge', 'cppAnnualAt65', 'oasStartAge', 'oasAnnualAt65',
]

export function answerIsUsable(meta: AnswerMeta | undefined): boolean {
  return !!meta && meta.status !== 'unknown' && meta.origin !== 'example'
}

export function guidedRequiredFields(inputs?: Inputs): string[] {
  const conditional = [
    ...(inputs?.partner ? [
      'partner.currentAge', 'partner.cppStartAge', 'partner.cppAnnualAt65',
      'partner.oasStartAge', 'partner.oasAnnualAt65',
    ] : []),
    ...(inputs?.fhsa ? ['fhsa.balance', 'fhsa.annualContribution', 'fhsa.openedYearsAgo'] : []),
    ...(inputs?.lockedRetirement ? ['lockedRetirement.balance', 'lockedRetirement.accessibleAge',
      ...(inputs.partner ? ['lockedRetirement.owner'] : [])] : []),
  ]
  return [...GUIDED_REQUIRED_FIELDS, ...conditional]
}

export function guidedPlanReady(answerMeta: Record<string, AnswerMeta>, inputs?: Inputs): boolean {
  return guidedRequiredFields(inputs).every((field) => answerIsUsable(answerMeta[field]) &&
    (field !== 'lockedRetirement.owner' || answerMeta[field]?.status === 'confirmed'))
}

export interface AccountSummary {
  mainAccounts: number
  fhsa: number
  locked: number
  totalAccounts: number
  accessibleNow: number
}

export function accountSummary(inputs: Inputs): AccountSummary {
  const mainAccounts = inputs.balances.tfsa + inputs.balances.rrsp + inputs.balances.nonReg
  const fhsa = inputs.fhsa?.balance ?? 0
  const locked = inputs.lockedRetirement?.balance ?? 0
  return {
    mainAccounts,
    fhsa,
    locked,
    totalAccounts: mainAccounts + fhsa + locked,
    // FHSA is purpose-restricted and locked funds are unavailable before
    // accessibleAge. Keep the conservative current-liquidity label separate.
    accessibleNow: mainAccounts,
  }
}

export interface GuidedResultSummary {
  success: boolean
  depletedAge: number | null
  need: number
  available: number
  shortfall: number
}

export function guidedResultSummary(result: ProjectionResult): GuidedResultSummary {
  const row = result.depletedAge == null
    ? result.rows.at(-1)
    : result.rows.find((candidate) => candidate.age === result.depletedAge)
  return {
    success: result.success,
    depletedAge: result.depletedAge,
    need: row ? row.netCash + row.shortfall : 0,
    available: row?.netCash ?? 0,
    shortfall: row?.shortfall ?? 0,
  }
}
