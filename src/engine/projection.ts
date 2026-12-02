import { preparePostFire } from './postFireCashFlows'
import { allocateOrderedWithdrawals, searchWithdrawalTarget } from './withdrawalSearch'
import {
  ACCOUNT_TYPES,
  type AccountType,
  type AnnualTaxLimitationCode,
  type Inputs,
  type Phase,
  type ProjectionResult,
  type Strategy,
  type TaxBySource,
  type YearRow,
} from './types'
import { sideIncomeDeductions } from './payroll'
import { HBP_LIMIT_PER_BUYER, hbpBuyers, hbpGraceYears, hbpLimitFor, splitHbpWithdrawal } from './funding'
import { incomeTax, PLAN_TAX_YEAR, probateTax, rulesForCalendarYear, selectPlanTaxRules, taxRuleProvenance, type TaxRuleContext } from './tax'
import { CAPITAL_GAINS_INCLUSION } from './taxData'
import { terminalTax, type TerminalTaxPerson } from './terminalTax'
import {
  OAS_CLAWBACK_THRESHOLD,
  anchorBenefitRules,
  basisAnnualAmount,
  benefitIncomeBasis,
  benefitRuleProvenance,
  ccbAnnual,
  oasAfterClawback,
  type BenefitBasis,
} from './benefits'
import { inputsCppAnnual, inputsOasAnnual } from './pensionProvenance'
import { minimumForRrif, rrifMinFactorElected } from './rrif'
import type { InputsV2 } from './model'
import { openingSpousalAttributionLedger, type SpousalAttributionLedger } from './spousalAttribution'
import { personProjectionTax } from './personProjectionTax'
import { pensionPaid } from './pensionPaid'
export { pensionPaid } from './pensionPaid'
import { buildDebtStream, impliedRate, releasedMortgagePayment, yearStartSale, type DebtStream } from './debts'
import { allocateContributions, planAnnualHousingFunding, planPurchaseFunding, reconcileMortgagePayment, type PurchaseAllocation, type FundingGap } from './funding'
import { disposeHolding, nominalFactor, toNominal, toReal } from './capitalGains'

/** Per-year, per-account return override; default uses inputs.returns. */
export type ReturnSampler = (age: number, account: AccountType) => number

/**
 * Employer pension paid at a given age: the lifetime annuity plus the bridge
 * benefit (which ends at 65), in today's dollars. A partially-indexed pension
 * loses real value every payment year: its nominal amount grows at only
 * indexation × CPI, so in this real-dollar frame it shrinks by the gap.
 */
/**
 * BE-39 A. The current retirement age of each person in the plan. The canonical
 * model stores one `retirementAge` per person; when it is not available this
 * falls back to the legacy `fireAge`, and to the age the partner has reached
 * when the primary retires (the same relation the canonical migration records).
 * This is the age the CPP/QPP early-claim dilution relief is computed from, so
 * both the cash projection and the personal tax ledger use one answer.
 */
function retirementAgeFor(inputs: Inputs, canonical?: InputsV2): (role: 'self' | 'partner') => number {
  return (role) => {
    if (canonical) {
      const person = canonical.people.find(item => item.role === role)
      if (person) return person.retirementAge
    }
    return role === 'self'
      ? inputs.fireAge
      : (inputs.partner?.currentAge ?? inputs.currentAge) + (inputs.fireAge - inputs.currentAge)
  }
}

/** Annual tax context for a withdrawal whose cash must exist at year start. */
function purchaseTaxIncrement(inputs: Inputs, age: number, rent: number, canonical?: InputsV2, legacyRules?: TaxRuleContext, postFireTaxable: [number, number] = [0, 0]): (taxable: number, rrspGross: number) => number {
  const partnerAge = inputs.partner ? inputs.partner.currentAge + age - inputs.currentAge : null
  const ages = partnerAge === null ? [age] : [age, partnerAge]
  const retirementAge = retirementAgeFor(inputs, canonical)
  // BE-39 A: one shared formula, and the current retirement age for the relief.
  const cppFor = (person: Inputs | NonNullable<Inputs['partner']>, role: 'self' | 'partner') =>
    inputsCppAnnual(person, person.cppStartAge, inputs.province, retirementAge(role))
  const cpp = (age >= inputs.cppStartAge ? cppFor(inputs, 'self') : 0) +
    (inputs.partner && partnerAge !== null && partnerAge >= inputs.partner.cppStartAge
      ? cppFor(inputs.partner, 'partner') : 0)
  const pension = pensionPaid(inputs.pension, age, inputs.inflation ?? 0.021) +
    (inputs.partner && partnerAge !== null ? pensionPaid(inputs.partner.pension, partnerAge, inputs.inflation ?? 0.021) : 0)
  const oasGross = [age >= inputs.oasStartAge
    ? inputsOasAnnual(inputs, inputs.oasStartAge) * (age >= 75 ? 1.1 : 1) : 0]
  if (inputs.partner && partnerAge !== null) oasGross.push(partnerAge >= inputs.partner.oasStartAge
    ? inputsOasAnnual(inputs.partner, inputs.partner.oasStartAge) * (partnerAge >= 75 ? 1.1 : 1) : 0)
  const ei = inputs.extraIncome
  const extraIncome = ei && age >= Math.max(ei.fromAge, inputs.fireAge) && age <= ei.toAge ? ei.annual : 0
  const totalTax = (purchaseTaxable: number, rrspGross: number) => {
    const share = (cpp + pension + rent + purchaseTaxable) / ages.length
    return ages.reduce((sum, personAge, i) => {
      const personTaxable = share + (i === 0 ? extraIncome : 0) + (postFireTaxable[i] ?? 0)
      const oas = oasAfterClawback(oasGross[i], personTaxable)
      return sum + incomeTax(personTaxable + oas, inputs.province, {
        age: personAge,
        pensionIncome: pension / ages.length + (personAge >= 65 ? rrspGross / ages.length : 0),
      }, legacyRules)
    }, 0)
  }
  const base = totalTax(0, 0)
  return (taxable, rrspGross) => Math.max(0, totalTax(taxable, rrspGross) - base)
}

/** Fallback funding order once the strategy's planned RRSP draw is taken. */
const STRATEGY_ORDER: Record<Strategy, AccountType[]> = {
  meltdownPaced: ['nonReg', 'tfsa', 'rrsp'],
  rrspFirst: ['rrsp', 'nonReg', 'tfsa'],
  nonRegFirst: ['nonReg', 'rrsp', 'tfsa'],
  tfsaFirst: ['tfsa', 'nonReg', 'rrsp'],
}

interface WithdrawalOutcome {
  withdrawals: Record<AccountType, number>
  tax: number
  taxablePerPerson?: number
  /** portion of the year's tax attributable to RRSP/RRIF withdrawals */
  rrspTax: number
  oasNet: number
  /** GIS received (tax-free, income-tested on taxable income excl. OAS) */
  gis: number
  /** The basis the GIS/Allowance were priced from (BE-26 A). */
  gisBasis?: Extract<BenefitBasis, { status: 'modeled' }>
  /** CCB received (tax-free, income-tested on taxable income incl. OAS) */
  ccb: number
  netCash: number
  taxPeople: TerminalTaxPerson[]
  byPersonTax?: YearRow['byPersonTax']
  taxUnsupportedReason?: string
  /** The year's post-payment spousal attribution state, for the next year. */
  spousalAttribution?: SpousalAttributionLedger
}

/**
 * Distribute a total gross withdrawal G across accounts (RRIF minimum first,
 * then along the configured order) and compute the resulting after-tax cash.
 *
 * Household mode splits taxable income equally between spouses (approximates
 * ideal income splitting via spousal RRSPs / pension splitting); OAS clawback
 * is applied per person on their share.
 */
export interface Step {
  account: AccountType
  /** cumulative ceiling on this account's withdrawal for the year */
  cap?: number
}

/** BE-47: an unpaid HBP instalment included in the borrower's income (null: borrower unknown). */
type HbpIncome = { personId: string | null; amount: number }

function evaluate(
  G: number,
  balances: Record<AccountType, number>,
  forcedRrsp: number,
  gainFraction: number,
  cpp: number,
  pension: number,
  oasGrossPerPerson: number[],
  agesPerPerson: number[],
  extraTaxable: number,
  nonRegDistributions: number,
  rent: number,
  extraIncome: number,
  postFireCash: number,
  postFireTaxable: [number, number],
  nUnder6: number,
  n6to17: number,
  steps: Step[],
  inputs: Inputs,
  prepaidPurchaseTax: number,
  purchaseRrspWithdrawal: number,
  purchaseNonRegTaxable: number,
  propertySaleTaxable: number,
  canonical?: InputsV2,
  taxYear?: number,
  spousalAttribution?: SpousalAttributionLedger,
  legacyRules?: TaxRuleContext,
  hbpIncome?: HbpIncome[],
): WithdrawalOutcome {
  const w = allocateOrderedWithdrawals(G, balances, forcedRrsp, steps)

  const persons = oasGrossPerPerson.length
  // extraTaxable is taxable but not cash-in-hand (reinvested distributions,
  // sale gains whose proceeds land in non-registered); rent is both taxable
  // and spendable, and splits like any jointly-held asset. extraIncome
  // (Barista/side income) cannot: employment-type income is taxed entirely
  // on whoever earned it — pension splitting and spousal RRSPs don't apply
  // to it — so it's attributed in full to person 0 instead of pooled.
  // employer pension pools like the rest: RPP annuities are splittable at
  // any age federally (Quebec's provincial 65+ rule is a known simplification)
  const pooledTaxable =
    cpp + pension + extraTaxable + rent + w.rrsp +
    w.nonReg * gainFraction * CAPITAL_GAINS_INCLUSION
  const share = pooledTaxable / persons
  let oasNet = 0
  let tax = 0
  const taxPeople: TerminalTaxPerson[] = []
  // BE-46: side income carries its payroll contributions: cash withheld, the
  // enhanced/second contributions deducted and the base ones credited.
  const sideKind = inputs.extraIncome?.kind ?? 'employment'
  const payroll = sideIncomeDeductions(extraIncome, sideKind, inputs.province, agesPerPerson[0])
  for (let i = 0; i < persons; i++) {
    const personExtra = (i === 0 ? extraIncome - payroll.taxDeduction : 0) + (postFireTaxable[i] ?? 0)
    const personTaxable = share + personExtra
    const personOas = oasAfterClawback(oasGrossPerPerson[i], personTaxable)
    oasNet += personOas
    // eligible pension income: employer RPP annuities at any age; RRIF
    // withdrawals only at 65+
    const pensionIncome =
      pension / persons + (agesPerPerson[i] >= 65 ? (w.rrsp + purchaseRrspWithdrawal) / persons : 0)
    const credits = {
      age: agesPerPerson[i],
      pensionIncome,
      ...(i === 0 && extraIncome > 0 ? { payrollCredit: payroll.creditAmount, employmentAmount: payroll.employmentAmount } : {}),
    }
    const taxableIncome = personTaxable + personOas
    taxPeople.push({ taxableIncome, credits, oasGross: oasGrossPerPerson[i], oasNet: personOas })
    tax += incomeTax(taxableIncome, inputs.province, credits, legacyRules)
  }
  // GIS: requires receiving OAS; income test is on combined household income
  // excl. OAS (TFSA withdrawals are invisible to it; work income gets an
  // exemption) — a couple's GIS eligibility is assessed on family income
  // regardless of which spouse earned what. BE-26 A: the household category
  // (single / both pensioners / one pensioner with an Allowance spouse / one
  // pensioner whose spouse has neither) picks both the maximum and the
  // cut-off, and the Allowance is computed inside that same category rather
  // than added from a household-wide helper.
  const receivingOas = oasGrossPerPerson.map((o) => o > 0)
  const gisIncome = pooledTaxable + extraIncome - payroll.taxDeduction + postFireTaxable[0] + postFireTaxable[1]
  // One classification decides the row, the amount and the Allowance in pay.
  // The projection always has both spouses' ages and OAS flags, so the only
  // non-modelled outcome here is `none` (nobody draws OAS, so neither the GIS
  // nor the Allowance is payable) — a real zero, via `basisAnnualAmount`.
  // Only employment and self-employment earnings get the work exemption;
  // dividends, royalties and other side income count in full.
  const legacyBasis = benefitIncomeBasis(receivingOas, agesPerPerson, gisIncome, {
    workIncome: [sideKind === 'other' ? 0 : extraIncome],
  })
  const gis = basisAnnualAmount(legacyBasis)
  // CCB's AFNI approximation, unlike GIS, includes OAS
  const totalTaxable = pooledTaxable + extraIncome - payroll.taxDeduction + postFireTaxable[0] + postFireTaxable[1] + oasNet
  // BE-38 B2: the CCB is priced from the selected, sourced, versioned pack
  // (`anchorBenefitRules()`), not from a literal in benefits.ts.
  const ccb = ccbAnnual(nUnder6, n6to17, totalTaxable, anchorBenefitRules())
  let netCash =
    cpp + pension + oasNet + gis + ccb + rent + extraIncome + postFireCash - payroll.contributions + w.tfsa + w.rrsp + w.nonReg - tax + prepaidPurchaseTax
  let rrspTax = totalTaxable > 0 ? tax * (w.rrsp / totalTaxable) : 0
  let taxablePerPerson = totalTaxable / persons
  if (canonical && taxYear !== undefined) {
    const person = personProjectionTax({ plan: canonical, inputs, year: taxYear,
      selfAge: agesPerPerson[0], withdrawals: w, registeredBalance: balances.rrsp,
      nonRegGainFraction: gainFraction,
      postFireOther: Object.fromEntries(canonical.people.map(person => [person.id, postFireTaxable[person.role === 'self' ? 0 : 1]])),
      nonRegDistributions, rent, otherWork: extraIncome, otherWorkKind: sideKind, payroll, hbpIncome,
      oasGross: oasGrossPerPerson, purchaseRrspWithdrawal,
      purchaseNonRegTaxable, propertySaleTaxable, spousalAttribution })
    if (person.status === 'ok') {
      tax = person.tax.total
      oasNet = person.oasNet
      const householdTaxable = Object.values(person.tax.byPerson).reduce((sum, row) => sum + row.taxableIncome, 0)
      taxablePerPerson = householdTaxable / persons
      rrspTax = householdTaxable > 0 ? tax * (w.rrsp / householdTaxable) : 0
      taxPeople.length = 0
      const selfId = canonical.people.find(p => p.role === 'self')?.id
      for (const row of Object.values(person.tax.byPerson)) {
        const personAge = canonical.people.find(p => p.id === row.personId)!.ageInBaseYear + taxYear - canonical.baseYear
        // The final return keeps the side income's payroll credits, as the
        // household estimate's people do.
        const payrollCredits = row.personId === selfId && extraIncome > 0
          ? { payrollCredit: payroll.creditAmount, employmentAmount: payroll.employmentAmount } : {}
        taxPeople.push({ taxableIncome: row.taxableIncome, credits: { age: personAge,
          pensionIncome: row.federalPensionEligible, ...payrollCredits },
          oasGross: person.oasByPerson[row.personId]?.gross ?? 0,
          oasNet: person.oasByPerson[row.personId]?.net ?? 0 })
      }
      // The same basis object the legacy path uses, so the year row's category
      // and cut-off describe whichever income basis was actually priced.
      const personBasis = benefitIncomeBasis(receivingOas, agesPerPerson, person.taxableExOas,
        { workIncome: person.earnedWork })
      const personGis = basisAnnualAmount(personBasis)
      const personCcb = ccbAnnual(nUnder6, n6to17, householdTaxable, anchorBenefitRules())
      // The ledger above deducted and credited the payroll; the cash is withheld here.
      netCash = cpp + pension + oasNet + personGis + personCcb + rent + extraIncome + postFireCash - payroll.contributions + w.tfsa + w.rrsp + w.nonReg - tax + prepaidPurchaseTax
      return { withdrawals: w, tax, rrspTax, oasNet, gis: personGis, gisBasis: personBasis.status === 'modeled' ? personBasis : undefined, ccb: personCcb,
        netCash, taxablePerPerson, taxPeople, byPersonTax: person.tax.byPerson,
        spousalAttribution: person.spousalAttribution }
    }
    return { withdrawals: w, tax, rrspTax, oasNet, gis,
      gisBasis: legacyBasis.status === 'modeled' ? legacyBasis : undefined,
      ccb, netCash, taxablePerPerson, taxPeople, taxUnsupportedReason: person.reason }
  }
  return { withdrawals: w, tax, rrspTax, oasNet, gis,
    gisBasis: legacyBasis.status === 'modeled' ? legacyBasis : undefined,
    ccb, netCash, taxablePerPerson, taxPeople }
}

/** Binary-search the gross withdrawal needed to hit the spending target. */
function solveWithdrawals(
  target: number,
  balances: Record<AccountType, number>,
  forcedRrsp: number,
  gainFraction: number,
  cpp: number,
  pension: number,
  oasGrossPerPerson: number[],
  agesPerPerson: number[],
  extraTaxable: number,
  nonRegDistributions: number,
  rent: number,
  extraIncome: number,
  postFireCash: number,
  postFireTaxable: [number, number],
  nUnder6: number,
  n6to17: number,
  steps: Step[],
  inputs: Inputs,
  prepaidPurchaseTax = 0,
  purchaseRrspWithdrawal = 0,
  purchaseNonRegTaxable = 0,
  propertySaleTaxable = 0,
  canonical?: InputsV2,
  taxYear?: number,
  spousalAttribution?: SpousalAttributionLedger,
  legacyRules?: TaxRuleContext,
  hbpIncome?: HbpIncome[],
): WithdrawalOutcome {
  const total = balances.tfsa + balances.rrsp + balances.nonReg
  const run = (G: number) =>
    evaluate(G, balances, forcedRrsp, gainFraction, cpp, pension, oasGrossPerPerson, agesPerPerson, extraTaxable, nonRegDistributions, rent, extraIncome, postFireCash, postFireTaxable, nUnder6, n6to17, steps, inputs, prepaidPurchaseTax, purchaseRrspWithdrawal, purchaseNonRegTaxable, propertySaleTaxable, canonical, taxYear, spousalAttribution, legacyRules, hbpIncome)

  return searchWithdrawalTarget(target, forcedRrsp, total, run)
}

/** Primary-timeline age at which the first government benefit begins. */
export function pensionStartAge(inputs: Inputs): number {
  let start = Math.min(inputs.cppStartAge, inputs.oasStartAge)
  if (inputs.partner) {
    const offset = inputs.currentAge - inputs.partner.currentAge
    start = Math.min(
      start,
      inputs.partner.cppStartAge + offset,
      inputs.partner.oasStartAge + offset,
    )
  }
  return start
}

export function runProjection(inputs: Inputs, sample?: ReturnSampler, canonical?: InputsV2, options?: { captureAnnualDetails?: boolean }): ProjectionResult {
  // BE-38 B1: one selected, versioned rule pack prices every tax figure in this
  // run — the year's income tax, the meltdown bracket ceiling and the closing
  // return. An unknown jurisdiction raises the selector's concrete reason here
  // instead of silently pricing from another jurisdiction's table.
  const rules = selectPlanTaxRules({ jurisdiction: inputs.province, taxYear: PLAN_TAX_YEAR })
  const taxRules = taxRuleProvenance(rules)
  // BE-45: the calendar year of each projected row, so a pack whose own year
  // is a part-year blend (NL's 2026 BPA) prices later years at their own value.
  const baseCalendarYear = canonical?.baseYear ?? PLAN_TAX_YEAR
  // BE-38 B2: one selected, versioned CCB payment-period pack prices every CCB
  // figure in this run. The plan anchor is a published July-June period, so a
  // CCB amount is never silently indexed for a projected year.
  const benefitRules = benefitRuleProvenance(anchorBenefitRules())
  const postFire = preparePostFire(inputs, { captureItems: options?.captureAnnualDetails ?? false })
  const bal: Record<AccountType, number> = { ...inputs.balances }
  // ACB stays in nominal dollars; liquid balances and public charts remain in
  // base-year purchasing power until the annual-state consumer migration.
  let nonRegBook = inputs.nonRegBook
  const pensionAge = pensionStartAge(inputs)
  const partner = inputs.partner ?? null
  const rows: YearRow[] = []
  let depletedAge: number | null = null
  let rrspTaxTotal = 0
  let finalYearPeople: TerminalTaxPerson[] = []
  const unfundedObligations: FundingGap[] = []
  let taxUnsupportedReason: string | undefined
  let investmentSaleTaxUnsupported = false
  let nonRegLossTaxUnverified = false
  // Review fix B2: the spousal premiums' already-attributed state lives for the
  // whole projection (per account, per premium), is seeded once at the plan's
  // base year, and is advanced by each settled year. It is never written back
  // into the canonical plan, so `runProjection` stays pure and re-runnable.
  let spousalAttribution: SpousalAttributionLedger = canonical ? openingSpousalAttributionLedger(canonical) : {}
  if (canonical && inputs.fireAge > inputs.currentAge && canonical.accounts.some(account => account.kind === 'rrif' && account.balance > 0))
    taxUnsupportedReason = 'working RRIF minimum requires BE-14 B cash and tax settlement'

  // debt payments are fixed in nominal dollars — inflation erodes them in
  // this real-dollar frame. During accumulation they're assumed already
  // netted out of annualSavings; in retirement they add to the spending
  // target until each loan is paid off.
  const years = inputs.lifeExpectancy - inputs.currentAge + 1
  const inflation = inputs.inflation ?? 0.021
  const debtStream = buildDebtStream(inputs.debts ?? [], years, inflation)

  const pr = inputs.principalResidence
  const plannedPurchase = pr && pr.mode === 'planned' ? pr : null
  // BE-47: the Home Buyers' Plan. A first-home purchase may take up to 60,000
  // per buyer from that buyer's own RRSPs tax-free (CRA, withdrawals after
  // April 16, 2024), repaid 1/15 a year after a grace period set by the
  // withdrawal year; an unpaid instalment is included in the borrower's income.
  const hbpEligible = !!plannedPurchase && plannedPurchase.hbp !== false
  // The HBP balance is a dollar debt, so loans are held in nominal dollars
  // from the withdrawal year and each instalment is deflated to the row's
  // real dollars when it falls due.
  let hbpLoans: { personId: string | null; nominalBalance: number; nominalInstalment: number }[] = []
  let hbpFirstRepayIdx = Infinity
  const startHbp = (withdrawal: number, buyers: ReturnType<typeof hbpBuyers>, yearIdx: number) => {
    if (withdrawal <= 0) return
    const toNominalDollars = nominalFactor(inflation, yearIdx)
    hbpLoans = splitHbpWithdrawal(withdrawal, buyers, HBP_LIMIT_PER_BUYER / toNominalDollars).map(loan => ({ personId: loan.personId,
      nominalBalance: loan.amount * toNominalDollars, nominalInstalment: loan.amount * toNominalDollars / 15 }))
    hbpFirstRepayIdx = yearIdx + hbpGraceYears(baseCalendarYear + yearIdx)
  }
  // clamp for safety; validation flags a buy age before currentAge
  const buyYearIdx = plannedPurchase
    ? Math.max(0, plannedPurchase.buyAtAge - inputs.currentAge)
    : null
  const purchaseTerms = plannedPurchase
    ? planPurchaseFunding(plannedPurchase, Math.max(inputs.currentAge, plannedPurchase.buyAtAge)) : null

  // a property-linked mortgage amortizes on its own precomputed stream (same
  // math as the household debts array) so it can be discharged in full from
  // sale proceeds instead of continuing forever. A future purchase's mortgage
  // is built the same way but starting from buyYearIdx: since the engine
  // works entirely in today's-dollar real terms, a fixed real payment at a
  // future origination decays from *that* year exactly like an existing
  // mortgage decays from year 0 — so the stream is just time-shifted, no
  // extra deflation math needed. Zero-padding the front makes every existing
  // per-year access to opening and closing balances uses the same offset.
  const prMortgage = (() => {
    if (plannedPurchase) {
      const principal = purchaseTerms?.mortgagePrincipal ?? 0
      const payment = plannedPurchase.annualMortgagePayment ?? 0
      if (principal <= 0 || payment <= 0 || !plannedPurchase.mortgageYears) return null
      const startIdx = buyYearIdx!
      const stream = buildDebtStream(
        [{ kind: 'mortgage', balance: principal, annualPayment: payment, yearsRemaining: plannedPurchase.mortgageYears }],
        Math.max(0, years - startIdx),
        inflation,
      )
      const zeros = new Array(Math.min(startIdx, years)).fill(0)
      return {
        payment: [...zeros, ...stream.payment].slice(0, years),
        openingBalance: [...zeros, ...stream.openingBalance].slice(0, years),
        closingBalance: [...zeros, ...stream.closingBalance].slice(0, years),
        interest: [...zeros, ...stream.interest].slice(0, years),
      }
    }
    return pr && pr.mode !== 'planned' && pr.mortgage
      ? buildDebtStream([{ kind: 'mortgage', ...pr.mortgage }], years, inflation)
      : null
  })()

  let fhsaBal = inputs.fhsa?.balance ?? 0
  let fhsaActive = !!inputs.fhsa
  let lockedBal = inputs.lockedRetirement?.balance ?? 0
  let unpaidPlannedMortgage = 0
  let unpaidSaleDebt = 0
  let prSold = false
  const plannedMortgageRate = plannedPurchase && plannedPurchase.mortgageYears && plannedPurchase.annualMortgagePayment
    ? impliedRate(plannedPurchase.price - plannedPurchase.downPayment,
      plannedPurchase.annualMortgagePayment, plannedPurchase.mortgageYears)
    : 0

  // a planned purchase doesn't exist until buyAtAge
  let prValue = plannedPurchase ? 0 : pr && pr.mode !== 'planned' ? pr.value : 0
  const ips = (inputs.investmentProperties ?? []).map((p) => ({
    value: p.value,
    acb: p.acb,
    saleExpenses: p.saleExpenses ?? 0,
    appreciation: p.appreciation,
    sellAtAge: p.sellAtAge,
    sold: false,
    rent: p.annualRent ?? 0,
    mortgage: p.mortgage
      ? buildDebtStream([{ kind: 'mortgage', ...p.mortgage }], years, inflation)
      : null,
  }))

  for (let age = inputs.currentAge; age <= inputs.lifeExpectancy; age++) {
    const phase: Phase =
      age < inputs.fireAge ? 'accumulation' : age < pensionAge ? 'bridge' : 'pension'

    let withdrawals: Record<AccountType, number> = { tfsa: 0, rrsp: 0, nonReg: 0 }
    let cpp = 0
    let oas = 0
    let gis = 0
    let gisBasisOut: Extract<BenefitBasis, { status: 'modeled' }> | undefined
    let ccb = 0
    let tax = 0
    let netCash = 0
    let shortfall = 0
    let extraTaxable = 0
    let saleGainsTaxable = 0
    let accumulationSaleTax = 0
    const saleTaxObligations: { amount: number; propertyIdx: number }[] = []
    let taxablePerPerson = 0
    let yearTaxPeople: TerminalTaxPerson[] = []
    let byPersonTax: YearRow['byPersonTax']
    let taxBySource: TaxBySource = { rrsp: 0, nonReg: 0, cpp: 0, oas: 0, property: 0, extraIncome: 0, postFireIncome: 0, pension: 0 }
    let taxableBySource: TaxBySource = { rrsp: 0, nonReg: 0, cpp: 0, oas: 0, property: 0, extraIncome: 0, postFireIncome: 0, pension: 0 }
    let dpAccumTax = 0
    let hbpUnpaidTax = 0
    let purchaseTaxable = 0
    let purchaseTaxPaid = 0
    let purchaseNonRegTaxable = 0
    let purchaseRrspWithdrawal = 0
    let purchaseFunding: YearRow['purchaseFunding'] = null
    let housingFunding: YearRow['housingFunding'] = null
    const yearGaps: FundingGap[] = []
    const yearIdx = age - inputs.currentAge
    const factor = nominalFactor(inflation, yearIdx)
    // Opt-in observer: snapshots never participate in economic decisions.
    const positions = () => ({ ...bal, fhsa: fhsaBal, locked: lockedBal,
      property: prValue + ips.reduce((sum, p) => sum + p.value, 0) })
    const detail = options?.captureAnnualDetails ? {
      postFire: [] as NonNullable<YearRow['annualDetails']>['postFire'],
      taxLimitations: [] as NonNullable<YearRow['annualDetails']>['taxLimitations'],
      year: baseCalendarYear + yearIdx, factor,
      taxRules: taxRuleProvenance(rulesForCalendarYear(rules, baseCalendarYear + yearIdx)),
      openingFactor: nominalFactor(inflation, Math.max(0, yearIdx - 1)),
      opening: positions(), changes: [] as { label: string; amounts: Record<string, number> }[],
      nonRegAcbNominal: 0, spendingTarget: null as number | null,
      debtInterest: 0, debtPrincipal: 0,
      sales: [] as { field: string; owed: number; proceeds: number; cashNeeded: number }[],
      debtEvents: [] as NonNullable<YearRow['annualDetails']>['debtEvents'],
      debtSchedule: [] as NonNullable<YearRow['annualDetails']>['debtSchedule'],
      retainedDebt: { sale: 0, mortgage: 0 },
      funding: [] as { eventId: string; field: string; allocation: PurchaseAllocation }[],
      cash: null as NonNullable<YearRow['annualDetails']>['cash'],
      hbp: { due: 0, repaid: 0, unpaidTax: 0 }, workingSavings: null as number | null,
    } : undefined
    const noteTaxLimit = (code: AnnualTaxLimitationCode, source?: { eventId?: string; field?: string }) => {
      if (detail && !detail.taxLimitations.some(item => item.code === code && item.eventId === source?.eventId && item.field === source?.field))
        detail.taxLimitations.push({ code, ...source })
    }
    // The run summary retains its original first-failure semantics. Only
    // an actual working year with a live RRIF pool gets this annual fact.
    if (detail && phase === 'accumulation' && bal.rrsp > 0 && canonical?.accounts.some(account => account.kind === 'rrif' && account.balance > 0))
      noteTaxLimit('workingRrifMinimum')
    const propertyHeldAtOpening = detail ? { residence: prValue > 0, investments: ips.map(p => p.value > 0) } : undefined
    const recordFunding = (eventId: string, field: string, allocation: PurchaseAllocation) => {
      if (detail) detail.funding.push({ eventId, field, allocation: { ...allocation, balances: { ...allocation.balances }, grossWithdrawals: { ...allocation.grossWithdrawals } } })
    }
    let observed = detail?.opening
    const record = (label: string) => {
      if (!detail || !observed) return
      const next = positions()
      const amounts = Object.fromEntries(Object.entries(next).map(([key, value]) =>
        [key, value - observed![key as keyof typeof next]]))
      detail.changes.push({ label, amounts })
      observed = next
    }
    const hbpDues = yearIdx >= hbpFirstRepayIdx
      ? hbpLoans.map(loan => {
        const nominal = Math.min(loan.nominalInstalment, loan.nominalBalance)
        loan.nominalBalance -= nominal
        return { personId: loan.personId, amount: nominal / factor }
      }).filter(due => due.amount > 1e-9)
      : []
    const hbpDue = hbpDues.reduce((sum, due) => sum + due.amount, 0)
    if (detail) detail.hbp.due = hbpDue
    const nonRegBookReal = () => toReal(nonRegBook, factor)
    // A purchase or housing-funding disposal can realize an unverified loss in
    // either phase; the funding planner reports it so no year's tax is called
    // exact when the loss treatment is unknown.
    const noteFundingLoss = (allocation: { nonRegLossRealized?: boolean } | null | undefined, source: { eventId: string; field: string }) => {
      if (!allocation?.nonRegLossRealized) return
      noteTaxLimit('nonRegLoss', source)
      taxUnsupportedReason ??= 'non-registered capital loss needs superficial-loss confirmation and owner-specific carry'
      nonRegLossTaxUnverified = true
    }
    if (plannedPurchase && yearIdx > buyYearIdx! && unpaidPlannedMortgage > 0) {
      const sellingAtOpen = plannedPurchase.sellAtAge !== null && age >= plannedPurchase.sellAtAge && prValue > 0
      unpaidPlannedMortgage *= sellingAtOpen ? 1 : (1 + plannedMortgageRate) / (1 + inflation)
    }

    // v1 boundary model: the balance keeps compounding while locked, then
    // joins the ordinary taxable registered bucket at the user-supplied age.
    // This occurs before the year's withdrawal solve, so that age is usable.
    if (inputs.lockedRetirement && lockedBal > 0 && age >= inputs.lockedRetirement.accessibleAge) {
      bal.rrsp += lockedBal
      lockedBal = 0
    }

    // CCB-eligible children this year (see Child); only used in the
    // retirement branch below — accumulation-year CCB is assumed already
    // folded into annualSavings
    const childAges = (inputs.children ?? [])
      .map((c) => c.age + yearIdx)
      .filter((a) => a >= 0 && a < 18)
    const nUnder6 = childAges.filter((a) => a < 6).length
    const n6to17 = childAges.length - nUnder6

    // future home purchase: the down payment is funded FHSA → TFSA →
    // non-registered → RRSP (fixed order, not configurable). FHSA collapses
    // in full (a qualifying withdrawal); any leftover funding need is taxed
    // at the working marginal rate pre-FIRE. Retirement purchases use the
    // annual tax context for gross-up, but only opening assets may close the
    // year-start transaction. Later income can fund ordinary annual costs.
    if (plannedPurchase && yearIdx === buyYearIdx) {
      const buyers = hbpEligible ? hbpBuyers(bal.rrsp, !!inputs.partner, canonical, baseCalendarYear + yearIdx) : []
      // The dollar limit, in this row's real dollars.
      const hbpLimit = hbpLimitFor(buyers, HBP_LIMIT_PER_BUYER / factor)
      if (phase === 'accumulation') {
        const plan = planPurchaseFunding(plannedPurchase, age, {
          balances: bal, fhsaBalance: fhsaActive ? fhsaBal : 0, nonRegBook: nonRegBookReal(),
          marginalRate: inputs.accumulationMarginalRate ?? 0.35,
          annualSavings: inputs.annualSavings,
          firstYearCost: (prMortgage?.payment[yearIdx] ?? 0) + plannedPurchase.netHoldingCostChange,
          hbpLimit,
        })
        if (plan.gap) yearGaps.push(plan.gap)
        else if (plan.allocation) {
          recordFunding(`purchase:${age}`, 'principalResidence.downPayment', plan.allocation)
          Object.assign(bal, plan.allocation.balances)
          noteFundingLoss(plan.allocation, { eventId: `purchase:${age}`, field: 'principalResidence.downPayment' })
          nonRegBook = toNominal(plan.allocation.nonRegBook, factor)
          dpAccumTax = plan.allocation.withdrawalTax
          purchaseNonRegTaxable = plan.allocation.nonRegTaxable
          purchaseRrspWithdrawal = plan.allocation.rrspWithdrawal
          purchaseFunding = {
            eventId: `purchase:${age}`, price: plannedPurchase.price,
            mortgagePrincipal: plan.mortgagePrincipal,
            downPaymentFromFhsa: plan.allocation.downPaymentFromFhsa,
            downPaymentFromAccounts: plan.allocation.downPaymentFromAccounts,
            grossWithdrawals: plan.allocation.grossWithdrawals,
            firstYearCostFromSavings: plan.allocation.firstYearCostFromSavings,
            firstYearCostFromOpening: plan.allocation.firstYearCostFromOpening,
            withdrawalTax: plan.allocation.withdrawalTax,
          }
          fhsaBal = 0
          fhsaActive = false
          prValue = plannedPurchase.price
          detail?.debtEvents.push({ id: 'principalResidence.mortgage', eventId: `purchase:${age}`, kind: 'borrowing', amount: plan.mortgagePrincipal, unpaid: 0 })
          startHbp(plan.allocation.hbpWithdrawal, buyers, yearIdx)
        }
      } else {
        const purchaseYearRent = ips.reduce((sum, p) => sum + (p.value > 0 ? p.rent : 0), 0)
        const plan = planPurchaseFunding(plannedPurchase, age, {
          balances: bal, fhsaBalance: fhsaActive ? fhsaBal : 0, nonRegBook: nonRegBookReal(),
          marginalRate: inputs.accumulationMarginalRate ?? 0.35,
          taxOnWithdrawal: purchaseTaxIncrement(inputs, age, purchaseYearRent, canonical, rulesForCalendarYear(rules, baseCalendarYear + yearIdx), postFire.at(yearIdx).incomeTaxableByPerson),
          annualSavings: 0, firstYearCost: 0, hbpLimit,
        })
        if (plan.gap) yearGaps.push(plan.gap)
        else if (plan.allocation) {
          recordFunding(`purchase:${age}`, 'principalResidence.downPayment', plan.allocation)
          Object.assign(bal, plan.allocation.balances)
          noteFundingLoss(plan.allocation, { eventId: `purchase:${age}`, field: 'principalResidence.downPayment' })
          nonRegBook = toNominal(plan.allocation.nonRegBook, factor)
          purchaseTaxable = plan.allocation.taxableWithdrawal
          purchaseTaxPaid = plan.allocation.withdrawalTax
          purchaseNonRegTaxable = plan.allocation.nonRegTaxable
          purchaseRrspWithdrawal = plan.allocation.rrspWithdrawal
          purchaseFunding = {
            eventId: `purchase:${age}`, price: plannedPurchase.price,
            mortgagePrincipal: plan.mortgagePrincipal,
            downPaymentFromFhsa: plan.allocation.downPaymentFromFhsa,
            downPaymentFromAccounts: plan.allocation.downPaymentFromAccounts,
            grossWithdrawals: plan.allocation.grossWithdrawals,
            firstYearCostFromSavings: 0, firstYearCostFromOpening: 0,
            withdrawalTax: plan.allocation.withdrawalTax,
          }
          fhsaBal = 0
          fhsaActive = false
          prValue = plannedPurchase.price
          detail?.debtEvents.push({ id: 'principalResidence.mortgage', eventId: `purchase:${age}`, kind: 'borrowing', amount: plan.mortgagePrincipal, unpaid: 0 })
          startHbp(plan.allocation.hbpWithdrawal, buyers, yearIdx)
        }
      }
    }

    // FHSA matures into the RRSP (tax-free, no room impact) the moment it
    // hits its 15-year clock or age 71, whichever comes first — from then on
    // it's ordinary RRSP money, so no separate withdrawal/tax path is needed.
    if (fhsaActive && inputs.fhsa) {
      const yearsOpen = inputs.fhsa.openedYearsAgo + yearIdx
      if (yearsOpen >= 15 || age >= 71) {
        bal.rrsp += fhsaBal
        fhsaBal = 0
        fhsaActive = false
      }
    }

    record('Opening transfers and purchase funding')

    // All planned sales close at the opening of the year, before interest,
    // rent, appreciation or the scheduled mortgage installment. If the lien
    // exceeds the sale price, draw only opening liquid assets. Any unpaid
    // remainder remains a debt and an explicit funding gap.
    const settleSale = (sale: ReturnType<typeof yearStartSale>, field: string) => {
      detail?.sales.push({ field, owed: sale.owed, proceeds: sale.proceeds, cashNeeded: sale.cashNeeded })
      let unsettledLien = 0
      if (sale.proceeds > 0) {
        bal.nonReg += sale.proceeds
        nonRegBook += toNominal(sale.proceeds, factor)
      }
      if (sale.cashNeeded > 0) {
        const plan = planAnnualHousingFunding(age, sale.cashNeeded, {
          balances: bal, nonRegBook: nonRegBookReal(), annualSavings: 0,
          marginalRate: inputs.accumulationMarginalRate ?? 0.35,
          taxOnWithdrawal: phase === 'accumulation' ? undefined : purchaseTaxIncrement(inputs, age, 0, canonical, rulesForCalendarYear(rules, baseCalendarYear + yearIdx), postFire.at(yearIdx).incomeTaxableByPerson),
        })
        if (plan.allocation) {
          recordFunding(`sale:${age}:${field}`, field, plan.allocation)
          Object.assign(bal, plan.allocation.balances)
          noteFundingLoss(plan.allocation, { eventId: `sale:${age}:${field}`, field })
          if (phase !== 'accumulation' && plan.allocation.taxableWithdrawal > 0)
            noteTaxLimit('saleLienTaxEstimate', { eventId: `sale:${age}:${field}`, field })
          nonRegBook = toNominal(plan.allocation.nonRegBook, factor)
          if (phase === 'accumulation') dpAccumTax += plan.allocation.withdrawalTax
          else {
            purchaseTaxable += plan.allocation.taxableWithdrawal
            purchaseTaxPaid += plan.allocation.withdrawalTax
          }
          purchaseNonRegTaxable += plan.allocation.nonRegTaxable
          purchaseRrspWithdrawal += plan.allocation.rrspWithdrawal
        }
        if (plan.gap) {
          unsettledLien = plan.gap.amount
          yearGaps.push({ ...plan.gap, eventId: `sale:${age}:${field}`, field, reason: 'saleDischarge' })
          unpaidSaleDebt += plan.gap.amount
        }
      }
      detail?.debtEvents.push({ id: field.replace('.sellAtAge', '.mortgage'), eventId: `sale:${age}:${field}`, kind: 'sale-discharge', amount: sale.owed - unsettledLien, unpaid: unsettledLien })
    }
    if (pr && pr.sellAtAge !== null && age >= pr.sellAtAge && prValue > 0) {
      const sale = yearStartSale(prValue, prMortgage, yearIdx, unpaidPlannedMortgage)
      settleSale(sale, 'principalResidence.sellAtAge')
      prValue = 0
      prSold = true
      unpaidPlannedMortgage = 0
    }
    for (let propertyIdx = 0; propertyIdx < ips.length; propertyIdx++) {
      const p = ips[propertyIdx]
      if (p.sellAtAge !== null && age >= p.sellAtAge && p.value > 0) {
        noteTaxLimit('investmentPropertySale', { eventId: `sale:${age}:investmentProperties.${propertyIdx}.sellAtAge`, field: `investmentProperties.${propertyIdx}.sellAtAge` })
        investmentSaleTaxUnsupported = true
        taxUnsupportedReason ??= 'investment-property sale requires verified building/land and CCA tax facts'
        if (p.saleExpenses > p.value) {
          noteTaxLimit('saleExpensesExceedValue', { field: `investmentProperties.${propertyIdx}.saleExpenses` })
          taxUnsupportedReason ??= 'projected selling expenses exceed property value'
        }
        const effectiveExpenses = Math.min(p.saleExpenses, p.value)
        const sale = yearStartSale(p.value - effectiveExpenses, p.mortgage, yearIdx)
        const disposal = disposeHolding({ marketValue: toNominal(p.value, factor), acb: p.acb },
          toNominal(p.value, factor), toNominal(effectiveExpenses, factor))
        if (disposal.status !== 'ok') {
          noteTaxLimit('propertyDisposalBasis', { field: `investmentProperties.${propertyIdx}.acb` })
          taxUnsupportedReason ??= disposal.reason
        }
        // The legacy cash preview can still run, but a loss without verified
        // CCA/land-building and superficial-loss facts is not a tax deduction.
        const gain = disposal.status === 'ok' ? toReal(disposal.value.gain * CAPITAL_GAINS_INCLUSION, factor) : 0
        extraTaxable += gain
        saleGainsTaxable += gain
        settleSale(sale, `investmentProperties.${propertyIdx}.sellAtAge`)
        p.value = 0
        p.sold = true
        if (phase === 'accumulation' && gain > 0) {
          const amount = gain * (inputs.accumulationMarginalRate ?? 0.35)
          accumulationSaleTax += amount
          saleTaxObligations.push({ amount, propertyIdx })
        }
      }
    }
    record('Property sale settlement')
    const releasedPayments =
      releasedMortgagePayment(prMortgage, prSold && !plannedPurchase, yearIdx) +
      ips.reduce((sum, p) => sum + releasedMortgagePayment(p.mortgage, p.sold, yearIdx), 0)
    const workingSavings = inputs.annualSavings + releasedPayments
    if (detail && phase === 'accumulation') detail.workingSavings = workingSavings
    let savingsAfterSaleTax = workingSavings
    // A same-year planned home's installment/holding cost already has a
    // claim on these savings. Do not let sale tax spend that cash and then
    // let the purchase ledger spend it again.
    const committedHousingCost = plannedPurchase && prValue > 0
      ? Math.max(0, (prMortgage?.payment[yearIdx] ?? 0) + plannedPurchase.netHoldingCostChange)
      : 0
    let freeSavingsForSaleTax = Math.max(0, workingSavings - committedHousingCost)
    // Gains tax is an annual cash obligation. Current-year savings can pay
    // it before new contributions; any remainder draws sale proceeds or
    // other liquid assets through the BE-30 funding allocator. A final
    // shortage remains a visible liability rather than negative cash.
    for (const obligation of saleTaxObligations) {
      const plan = planAnnualHousingFunding(age, obligation.amount, {
        balances: bal, nonRegBook: nonRegBookReal(), annualSavings: freeSavingsForSaleTax,
        marginalRate: inputs.accumulationMarginalRate ?? 0.35,
      })
      if (plan.allocation) {
        recordFunding(`sale:${age}:tax:${obligation.propertyIdx}`, `investmentProperties.${obligation.propertyIdx}.sellAtAge`, plan.allocation)
        Object.assign(bal, plan.allocation.balances)
        noteFundingLoss(plan.allocation, { eventId: `sale:${age}:tax:${obligation.propertyIdx}`, field: `investmentProperties.${obligation.propertyIdx}.sellAtAge` })
        nonRegBook = toNominal(plan.allocation.nonRegBook, factor)
        savingsAfterSaleTax -= plan.allocation.firstYearCostFromSavings
        freeSavingsForSaleTax -= plan.allocation.firstYearCostFromSavings
        dpAccumTax += plan.allocation.withdrawalTax
        purchaseNonRegTaxable += plan.allocation.nonRegTaxable
        purchaseRrspWithdrawal += plan.allocation.rrspWithdrawal
      }
      if (plan.gap) {
        yearGaps.push({ ...plan.gap, eventId: `sale:${age}:tax:${obligation.propertyIdx}`,
          field: `investmentProperties.${obligation.propertyIdx}.sellAtAge`, reason: 'saleTax' })
        unpaidSaleDebt += plan.gap.amount
      }
    }
    record('Sale tax funding')
    // net rent from properties still held (stops the year a property sells);
    // a linked mortgage's interest (not principal) is deductible against it,
    // capped at the rent itself — this model doesn't carry forward a rental
    // loss to shelter other income
    const rent = ips.reduce((s, p) => s + (p.value > 0 ? p.rent : 0), 0)
    const rentMortgageInterest = Math.min(
      rent,
      ips.reduce((s, p) => s + (p.value > 0 ? (p.mortgage?.interest[yearIdx] ?? 0) : 0), 0),
    )
    extraTaxable -= rentMortgageInterest

    // debt payments/balances shown and charged against spending: the
    // household's general debts plus any property-linked mortgage still
    // outstanding (properties already sold this year stop contributing —
    // their mortgage was just discharged from the sale proceeds above)
    let debtPayment =
      (debtStream.payment[yearIdx] ?? 0) +
      (prValue > 0 ? prMortgage?.payment[yearIdx] ?? 0 : 0) +
      ips.reduce((s, p) => s + (p.value > 0 ? p.mortgage?.payment[yearIdx] ?? 0 : 0), 0)
    let debtBalance =
      (debtStream.closingBalance[yearIdx] ?? 0) + unpaidSaleDebt +
      (prValue > 0 ? (prMortgage?.closingBalance[yearIdx] ?? 0) + unpaidPlannedMortgage : 0) +
      ips.reduce((s, p) => s + (p.value > 0 ? p.mortgage?.closingBalance[yearIdx] ?? 0 : 0), 0)
    // net change in living costs from a future purchase (rent saved, property
    // tax/insurance/maintenance added, etc. — excludes the mortgage payment
    // itself, already in debtPayment above); stops once sold like the mortgage
    const netHoldingCost = plannedPurchase && prValue > 0 ? plannedPurchase.netHoldingCostChange : 0
    // Barista FIRE: side income between fromAge (no earlier than FIRE) and toAge
    const ei = inputs.extraIncome
    const extraIncome =
      ei && age >= Math.max(ei.fromAge, inputs.fireAge) && age <= ei.toAge ? ei.annual : 0

    const pf = postFire.at(yearIdx)
    const pfTaxable = pf.incomeTaxableByPerson[0] + pf.incomeTaxableByPerson[1]
    if (detail) detail.postFire = pf.items

    // non-registered tax drag: yearly distributions are taxable when paid,
    // then reinvest (raising the ACB so they aren't taxed again at sale)
    if (detail) {
      detail.debtInterest = (debtStream.interest[yearIdx] ?? 0)
        + (prValue > 0 ? prMortgage?.interest[yearIdx] ?? 0 : 0)
        + ips.reduce((sum, p) => sum + (p.value > 0 ? p.mortgage?.interest[yearIdx] ?? 0 : 0), 0)
    }
    if (detail) {
      detail.debtPrincipal = debtPayment - detail.debtInterest
      // These are scheduled stream entries, not evidence that a debt was paid.
      // A stream uses F(t) for opening and F(t+1) for payment/interest/closing.
      const schedule = (id: string, stream: DebtStream | null, before: boolean, after: boolean) => {
        const borrowing = detail.debtEvents.find(event=>event.id===id && event.kind==='borrowing')?.amount ?? 0
        const sold = detail.debtEvents.some(event=>event.id===id && event.kind==='sale-discharge')
        if (!stream || (!before && !after && !borrowing)) return
        const opening = stream.openingBalance[yearIdx] ?? 0
        detail.debtSchedule.push({ id, opening: before ? opening : 0,
          borrowing, saleDischarge: sold ? opening : 0,
          payment: after ? stream.payment[yearIdx] ?? 0 : 0,
          interest: after ? stream.interest[yearIdx] ?? 0 : 0,
          closing: after ? stream.closingBalance[yearIdx] ?? 0 : 0 })
      }
      schedule('debts', debtStream, true, true)
      schedule('principalResidence.mortgage', prMortgage, propertyHeldAtOpening!.residence, prValue > 0)
      ips.forEach((p, i) => schedule(`investmentProperties.${i}.mortgage`, p.mortgage, propertyHeldAtOpening!.investments[i], p.value > 0))
    }
    const dist = bal.nonReg * (inputs.nonRegDistributionYield ?? 0)

    // government benefits accrue on each person's own timeline, whether or
    // not the household has FIRE'd yet (an older partner can be collecting
    // CPP/OAS during the primary's accumulation years)
    const partnerAge = partner ? partner.currentAge + (age - inputs.currentAge) : null
    // BE-39 A: the early-claim dilution relief runs off the person's *current*
    // retirement age. The `cppWork.retireAge` the estimator captured at apply
    // time is no longer read here — it never moved when the FIRE age did, so a
    // stale snapshot silently drove the relief factor.
    const reliefAge = retirementAgeFor(inputs, canonical)
    // `age` is the calendar year's age; the *claim* age is the person's own
    // start age, and `inputsCppAnnual` gates on it. Passing the calendar age
    // as the claim age would have re-priced the benefit every year.
    // The claim *age* is the person's own start age; the row's calendar age is
    // only the gate. `inputsCppAnnual` takes the claim age, so the gate is
    // explicit here — passing the calendar age as the claim age would re-price
    // the benefit every year.
    if (age >= inputs.cppStartAge) {
      cpp += inputsCppAnnual(inputs, inputs.cppStartAge, inputs.province, reliefAge('self'))
    }
    if (partner && partnerAge! >= partner.cppStartAge) {
      cpp += inputsCppAnnual(partner, partner.cppStartAge, inputs.province, reliefAge('partner'))
    }

    // employer pension runs on each person's own timeline, like CPP/OAS
    const pension =
      pensionPaid(inputs.pension, age, inflation) +
      (partner ? pensionPaid(partner.pension, partnerAge!, inflation) : 0)

    // OAS rises 10% automatically at 75
    const oasGrossPerPerson = [age >= inputs.oasStartAge
      ? inputsOasAnnual(inputs, inputs.oasStartAge) * (age >= 75 ? 1.1 : 1) : 0]
    const agesPerPerson = [age]
    if (partner) {
      oasGrossPerPerson.push(partnerAge! >= partner.oasStartAge
        ? inputsOasAnnual(partner, partner.oasStartAge) * (partnerAge! >= 75 ? 1.1 : 1) : 0)
      agesPerPerson.push(partnerAge!)
    }

    if (phase === 'accumulation') {
      // FHSA contribution is carved out of annualSavings before the
      // remainder is split across the three accounts
      const futureMortgagePayment = plannedPurchase && prValue > 0 ? prMortgage?.payment[yearIdx] ?? 0 : 0
      const housingCost = futureMortgagePayment + netHoldingCost
      if (plannedPurchase && prValue > 0 && yearIdx !== buyYearIdx && housingCost > 0) {
        // Reuse the purchase cash ledger for every later installment. Annual
        // savings arrive before the payment; only then are liquid assets sold.
        const plan = planAnnualHousingFunding(age, housingCost, {
          balances: bal, nonRegBook: nonRegBookReal(), marginalRate: inputs.accumulationMarginalRate ?? 0.35,
          annualSavings: savingsAfterSaleTax,
        })
        if (plan.allocation) {
          Object.assign(bal, plan.allocation.balances)
          noteFundingLoss(plan.allocation, { eventId: `purchase:${age}`, field: 'principalResidence.annualMortgagePayment' })
          nonRegBook = toNominal(plan.allocation.nonRegBook, factor)
          dpAccumTax += plan.allocation.withdrawalTax
          purchaseNonRegTaxable += plan.allocation.nonRegTaxable
          purchaseRrspWithdrawal += plan.allocation.rrspWithdrawal
          housingFunding = {
            eventId: `purchase:${age}`, cost: housingCost,
            fromSavings: plan.allocation.firstYearCostFromSavings,
            fromOpening: plan.allocation.firstYearCostFromOpening,
            grossWithdrawals: plan.allocation.grossWithdrawals,
            withdrawalTax: plan.allocation.withdrawalTax,
          }
        }
        if (plan.gap) {
          yearGaps.push(plan.gap)
          const funded = (plan.allocation?.firstYearCostFromSavings ?? 0) +
            (plan.allocation?.firstYearCostFromOpening ?? 0)
          const { unpaid: unpaidMortgage } = reconcileMortgagePayment(futureMortgagePayment, funded)
          debtPayment -= unpaidMortgage
          unpaidPlannedMortgage += unpaidMortgage
          debtBalance += unpaidMortgage
        }
      }
      const savingsBudget = Math.max(0, savingsAfterSaleTax - housingCost)
      // BE-47: an HBP instalment is repaid into the RRSP from this year's
      // savings first; what savings cannot cover is taxed as income.
      const hbpRepaid = Math.min(hbpDue, savingsBudget)
      if (detail) detail.hbp.repaid = hbpRepaid
      bal.rrsp += hbpRepaid
      hbpUnpaidTax = (hbpDue - hbpRepaid) * (inputs.accumulationMarginalRate ?? 0.35)
      if (detail) detail.hbp.unpaidTax = hbpUnpaidTax
      if (hbpUnpaidTax > 0) {
        // The tax on the unpaid part is cash: it is raised from liquid assets
        // like any other cost (grossing up a taxable sale), and a shortfall
        // is a funding gap rather than a negative account.
        const funding = planAnnualHousingFunding(age, hbpUnpaidTax, {
          balances: bal, nonRegBook: nonRegBookReal(), marginalRate: inputs.accumulationMarginalRate ?? 0.35,
          annualSavings: 0,
        })
        if (funding.allocation) {
          recordFunding(`hbp:${age}`, 'principalResidence.hbp', funding.allocation)
          Object.assign(bal, funding.allocation.balances)
          noteFundingLoss(funding.allocation, { eventId: `hbp:${age}`, field: 'principalResidence.hbp' })
          nonRegBook = toNominal(funding.allocation.nonRegBook, factor)
          dpAccumTax += funding.allocation.withdrawalTax
          purchaseNonRegTaxable += funding.allocation.nonRegTaxable
          purchaseRrspWithdrawal += funding.allocation.rrspWithdrawal
        }
        if (funding.gap) yearGaps.push({ eventId: `hbp:${age}`, field: 'principalResidence.hbp',
          amount: funding.gap.amount, reason: 'hbpRepaymentTax' })
      }
      record('Housing funding and HBP repayment/tax')
      const budget = savingsBudget - hbpRepaid
      const allocation = allocateContributions({
        age, budget,
        fhsa: fhsaActive && inputs.fhsa ? inputs.fhsa.annualContribution : 0,
        employee: inputs.lockedRetirement?.employeeContribution ?? 0,
        employer: inputs.lockedRetirement?.employerContribution ?? 0,
        split: inputs.savingsSplit,
      })
      yearGaps.push(...allocation.gaps)
      fhsaBal += allocation.fhsa
      const lockedEmployee = allocation.employee
      const lockedEmployer = allocation.employer
      if (inputs.lockedRetirement && age >= inputs.lockedRetirement.accessibleAge)
        bal.rrsp += lockedEmployee + lockedEmployer
      else
        lockedBal += lockedEmployee + lockedEmployer
      // a future mortgage/holding-cost change isn't already netted out of
      // annualSavings the way existing debts are assumed to be (the user set
      // that figure before this purchase existed)
      for (const t of ACCOUNT_TYPES) {
        const c = allocation.voluntary[t]
        bal[t] += c
        if (t === 'nonReg') nonRegBook += toNominal(c, factor)
      }
      record('Savings contributions including employer contributions')
      const marginal = inputs.accumulationMarginalRate ?? 0.35
      // working years: distributions taxed at the assumed marginal rate,
      // with the tax paid out of the account
      const dragTax = dist * marginal
      bal.nonReg -= dragTax
      nonRegBook += toNominal(dist - dragTax, factor)
      record('Distribution tax deducted from account')
      // net rent, taxed at the same marginal rate (after any mortgage
      // interest deduction), is saved on top of annualSavings (whose hint
      // tells the user to exclude rent)
      const rentTax = (rent - rentMortgageInterest) * marginal
      bal.nonReg += rent - rentTax
      nonRegBook += toNominal(rent - rentTax, factor)
      record('After-tax rent saved')
      // benefits already being collected pre-FIRE are saved after tax at the
      // working marginal rate (no clawback/GIS modelling here — employment
      // income is unknown, so this leans simple; high earners drawing OAS
      // while working would really face the recovery tax)
      const oasGross = oasGrossPerPerson.reduce((s, x) => s + x, 0)
      const benefitBase = cpp + oasGross + pension
      const benefitTax = benefitBase * marginal
      bal.nonReg += benefitBase - benefitTax
      nonRegBook += toNominal(benefitBase - benefitTax, factor)
      record('After-tax benefits saved')
      oas = oasGross
      tax = dragTax + rentTax + benefitTax + dpAccumTax + accumulationSaleTax + hbpUnpaidTax
      const marginalPurchaseTax = inputs.accumulationMarginalRate ?? 0.35
      const rrspWithdrawalTax = purchaseRrspWithdrawal * marginalPurchaseTax
      const nonRegWithdrawalTax = purchaseNonRegTaxable * marginalPurchaseTax
      rrspTaxTotal += rrspWithdrawalTax
      const cppTax = benefitBase > 0 ? benefitTax * (cpp / benefitBase) : 0
      const pensionTax = benefitBase > 0 ? benefitTax * (pension / benefitBase) : 0
      taxBySource = {
        rrsp: rrspWithdrawalTax, nonReg: dragTax + nonRegWithdrawalTax,
        cpp: cppTax, oas: benefitTax - cppTax - pensionTax,
        property: rentTax + accumulationSaleTax, extraIncome: 0, postFireIncome: 0, pension: pensionTax,
      }
      taxableBySource = {
        rrsp: purchaseRrspWithdrawal, nonReg: dist + purchaseNonRegTaxable,
        cpp, oas: oasGross,
        property: rent - rentMortgageInterest + saleGainsTaxable, extraIncome: 0, postFireIncome: 0, pension,
      }
      // Salary is not modeled in accumulation. Preserve the prior known-
      // income approximation for direct-engine callers of invalid plans, but
      // mark it unsupported below rather than calling it an actual tax base.
      const knownTaxable = Object.values(taxableBySource).reduce((sum, value) => sum + value, 0)
      yearTaxPeople = agesPerPerson.map((personAge) => ({
        taxableIncome: knownTaxable / agesPerPerson.length,
        credits: { age: personAge, pensionIncome: pension / agesPerPerson.length },
      }))
    } else {
      // An HBP instalment due in retirement is included in income (BE-47).
      extraTaxable += dist + purchaseTaxable + hbpDue

      // spousal age election: RRIF minimums may be computed from the younger
      // spouse's age — always optimal (lower forced withdrawals, more tax
      // deferral), so auto-applied rather than exposed as an input
      // P05: the pooled RRIF exists once the older person reaches 72; its
      // minimum is then priced from the younger spouse's age, including the
      // under-71 formula, instead of falling to zero.
      let rrifMin = bal.rrsp * rrifMinFactorElected(Math.max(...agesPerPerson), Math.min(...agesPerPerson))
      if (canonical) {
        const registered = canonical.accounts.filter(account => ['rrsp', 'spousalRrsp', 'rrif', 'lif'].includes(account.kind) && account.balance > 0)
        if (registered.length === 1 && registered[0].kind === 'rrif') {
          const minimum = minimumForRrif(registered[0], canonical.people, canonical.baseYear,
            canonical.baseYear + yearIdx, bal.rrsp)
          if (minimum.status === 'ok') rrifMin = minimum.amount
          else {
            noteTaxLimit('rrifMinimumUnconfirmed')
            taxUnsupportedReason ??= minimum.reason
            // Do not invent a mandatory withdrawal from the legacy factor
            // when the actual RRIF category/factor is unconfirmed.
            rrifMin = 0
          }
        } else if (registered.length === 1 && registered[0].kind === 'rrsp') {
          // Keep the old cash preview until the user confirms a legal
          // conversion. The person-tax capability gate rejects age 72+.
        }
        else if (registered.length > 1) {
          noteTaxLimit('multipleRegisteredAccounts')
          taxUnsupportedReason ??= 'multiple registered accounts need BE-14 B funding allocation'
        }
      }
      const forcedRrsp = Math.min(bal.rrsp, rrifMin)
      // bracket-capped meltdown: the RRSP funds spending first, but only as
      // much as spending needs and never beyond the room left in the chosen
      // ceiling (per person) after CPP/OAS — the first bracket by default,
      // or the second bracket / OAS clawback threshold for large RRSPs where
      // staying in bracket 1 forever just strands money into RRIF-forced
      // withdrawals and a fully-taxable estate. Nothing is withdrawn just to
      // prepay tax; the remainder rides past 71 and exits via RRIF minimums.
      // If the other accounts run dry, the RRSP is the uncapped last resort.
      let steps: Step[]
      if (inputs.strategy === 'meltdownPaced') {
        const capMode = inputs.meltdownBracketCap ?? 'bracket1'
        const bIdx = capMode === 'bracket2' ? 1 : 0
        const bracketTop =
          capMode === 'oasClawback'
            ? OAS_CLAWBACK_THRESHOLD
            : Math.min(rules.pack.federal.brackets[bIdx].upTo, rules.pack.provincial.brackets[bIdx].upTo)
        const persons = partner ? 2 : 1
        const committedTaxable =
          cpp + pension + extraTaxable + rent + extraIncome + pfTaxable +
          oasGrossPerPerson.reduce((s, x) => s + x, 0)
        const rrspCap = Math.max(rrifMin, bracketTop * persons - committedTaxable)
        steps = [
          { account: 'rrsp', cap: rrspCap },
          { account: 'nonReg' },
          { account: 'tfsa' },
          { account: 'rrsp' },
        ]
      } else {
        steps = STRATEGY_ORDER[inputs.strategy].map((account) => ({ account }))
      }
      // The legacy withdrawal solver accepts a nonnegative gain fraction, so a
      // holding whose cost exceeds its value is previewed as tax-free. The fact
      // only becomes a tax limit once a withdrawal actually settles the loss:
      // merely holding an unrealized loss is not a disposition. A sub-dollar
      // balance or withdrawal is drain residue, not a real disposal.
      const nonRegLossPreview = bal.nonReg > 1 && nonRegBookReal() > bal.nonReg + 1e-8
      const gainFraction = bal.nonReg > 0 ? Math.max(0, (bal.nonReg - nonRegBookReal()) / bal.nonReg) : 0

      // The purchase-year down payment has already been paid from opening
      // assets. The ordinary annual solver funds living costs, loan payments,
      // and ongoing home costs from the remaining assets and this year's
      // income, while reconciling purchase-withdrawal tax paid at closing.
      const spendTarget = inputs.retirementSpending + debtPayment + netHoldingCost + pf.expense
      if (detail) {
        detail.spendingTarget = spendTarget
        detail.cash = { postFireExpense: pf.expense, living: inputs.retirementSpending, debt: debtPayment, housing: netHoldingCost,
          payroll: sideIncomeDeductions(extraIncome, inputs.extraIncome?.kind ?? 'employment', inputs.province, age).contributions,
          prepaidPurchaseTax: purchaseTaxPaid }
      }
      const out = solveWithdrawals(
        spendTarget, bal, forcedRrsp, gainFraction, cpp, pension,
        oasGrossPerPerson, agesPerPerson, extraTaxable, dist, rent,
        extraIncome, pf.incomeCash, pf.incomeTaxableByPerson, nUnder6, n6to17, steps, inputs, purchaseTaxPaid, purchaseRrspWithdrawal,
        purchaseNonRegTaxable, saleGainsTaxable,
        canonical, canonical ? canonical.baseYear + yearIdx : undefined,
        spousalAttribution, rulesForCalendarYear(rules, baseCalendarYear + yearIdx), hbpDues,
      )
      // The accepted solve's ledger is the year's post-payment state; the
      // rejected binary-search candidates each started from the same
      // year-opening ledger, so this move is deterministic and cannot
      // double-count. An unsupported year returns no ledger and leaves it
      // untouched rather than fabricating an attribution.
      if (out.spousalAttribution) spousalAttribution = out.spousalAttribution
      if (out.taxUnsupportedReason) {
        noteTaxLimit('personTaxUnsupported')
        taxUnsupportedReason ??= out.taxUnsupportedReason
      }
      byPersonTax = out.byPersonTax
      if (nonRegLossPreview && out.withdrawals.nonReg > 1) {
        noteTaxLimit('nonRegLoss', { field: 'balances.nonReg' })
        taxUnsupportedReason ??= 'non-registered capital loss needs superficial-loss confirmation and owner-specific carry'
        nonRegLossTaxUnverified = true
      }
      if (canonical && (saleGainsTaxable || purchaseTaxable || purchaseNonRegTaxable || rentMortgageInterest)) {
        noteTaxLimit('propertyCashSettlement')
        taxUnsupportedReason ??= 'property sale, purchase or rental mortgage tax needs BE-14 B event settlement'
      }
      withdrawals = out.withdrawals
      yearTaxPeople = out.taxPeople
      tax = out.tax
      rrspTaxTotal += out.rrspTax
      oas = out.oasNet
      gis = out.gis
      gisBasisOut = out.gisBasis
      ccb = out.ccb
      netCash = out.netCash
      taxablePerPerson = out.taxablePerPerson ?? 0

      // proportional allocation of this year's tax across taxable
      // components (each component's share of total taxable income) —
      // sums exactly to `tax`; see TaxBySource
      const persons = partner ? 2 : 1
      const totalTaxable = taxablePerPerson * persons
      const nonRegGainTaxable = withdrawals.nonReg * gainFraction * CAPITAL_GAINS_INCLUSION
      const propertyTaxable = saleGainsTaxable + rent - rentMortgageInterest
      const taxShare = (component: number) => (totalTaxable > 0 ? tax * (component / totalTaxable) : 0)
      // Side income counts net of its payroll deduction; an unpaid HBP
      // instalment is RRSP income included in the year.
      const sideTaxable = extraIncome - sideIncomeDeductions(extraIncome, inputs.extraIncome?.kind ?? 'employment', inputs.province, age).taxDeduction
      rrspTaxTotal += taxShare(purchaseRrspWithdrawal + hbpDue)
      taxBySource = {
        rrsp: taxShare(withdrawals.rrsp + purchaseRrspWithdrawal + hbpDue),
        nonReg: taxShare(dist + nonRegGainTaxable + purchaseNonRegTaxable),
        cpp: taxShare(cpp),
        oas: taxShare(oas),
        property: taxShare(propertyTaxable),
        extraIncome: taxShare(sideTaxable),
        postFireIncome: taxShare(pfTaxable),
        pension: taxShare(pension),
      }
      taxableBySource = {
        rrsp: withdrawals.rrsp + purchaseRrspWithdrawal + hbpDue,
        nonReg: dist + nonRegGainTaxable + purchaseNonRegTaxable,
        cpp,
        oas,
        property: propertyTaxable,
        extraIncome: sideTaxable,
        postFireIncome: pfTaxable,
        pension,
      }

      if (netCash < spendTarget - 0.01) {
        shortfall = spendTarget - netCash
        if (depletedAge === null) depletedAge = age
      }

      // The annual solver can exhaust the accounts before a planned-home
      // installment is fully paid. Other annual costs take priority here;
      // only cash left for this mortgage may reduce its principal. The
      // existing total shortfall remains the all-costs spending deficit.
      const plannedMortgagePayment = plannedPurchase && prValue > 0
        ? (prMortgage?.payment[yearIdx] ?? 0) : 0
      if (plannedMortgagePayment > 0) {
        const cashForMortgage = netCash - (spendTarget - plannedMortgagePayment)
        const { unpaid } = reconcileMortgagePayment(plannedMortgagePayment, cashForMortgage)
        if (unpaid > 0.01) {
          unpaidPlannedMortgage += unpaid
          debtPayment -= unpaid
          debtBalance += unpaid
          yearGaps.push({ eventId: `purchase:${age}`,
            field: 'principalResidence.annualMortgagePayment',
            amount: unpaid, reason: 'purchaseCost' })
        }
      }

      // Reduce ACB proportionally to the non-registered withdrawal. The gross
      // withdrawal funds its own tax, so it can exceed the balance; a disposal
      // never removes more than the whole pool, and a drained pool keeps no
      // cost residue that would later read as an unrealized loss.
      if (withdrawals.nonReg > 0 && bal.nonReg > 0) {
        const disposed = Math.min(1, withdrawals.nonReg / bal.nonReg)
        nonRegBook = disposed >= 1 ? 0 : nonRegBook * (1 - disposed)
      }
      for (const t of ACCOUNT_TYPES) bal[t] -= withdrawals[t]
      if (bal.nonReg < 0.005) bal.nonReg = 0

      record('Regular gross withdrawals and drain rounding')
      // surplus cash (e.g. forced RRIF minimum above spending) reinvests taxed
      const surplus = netCash - spendTarget
      if (surplus > 0) {
        bal.nonReg += surplus
        nonRegBook += toNominal(surplus, factor)
      }
      // The distribution is taxable but not spendable in evaluate(): it is
      // automatically reinvested inside the account. Add its full amount to
      // ACB once; the cash tax is funded separately by the withdrawal solve.
      nonRegBook += toNominal(dist, factor)
    }

    record('Surplus cash reinvested')
    for (const t of ACCOUNT_TYPES) {
      bal[t] *= 1 + (sample ? sample(age, t) : inputs.returns[t]) - (inputs.fees ?? 0)
    }
    // FHSA piggybacks on the RRSP return/volatility assumption (same asset mix)
    if (fhsaActive) {
      fhsaBal *= 1 + (sample ? sample(age, 'rrsp') : inputs.returns.rrsp) - (inputs.fees ?? 0)
    }
    if (lockedBal > 0) {
      lockedBal *= 1 + (sample ? sample(age, 'rrsp') : inputs.returns.rrsp) - (inputs.fees ?? 0)
    }
    record('Investment return net of fees')
    if (prValue > 0 && pr) prValue *= 1 + pr.appreciation
    for (const p of ips) {
      if (p.value > 0) p.value *= 1 + p.appreciation
    }
    record('Property appreciation')
    if (detail) {
      detail.nonRegAcbNominal = nonRegBook
      detail.retainedDebt = { sale: unpaidSaleDebt, mortgage: unpaidPlannedMortgage }
    }
    const ipTotal = ips.reduce((s, p) => s + p.value, 0)

    if (yearGaps.length) {
      unfundedObligations.push(...yearGaps)
      if (depletedAge === null) depletedAge = age
    }

    rows.push({
      ...(detail ? { annualDetails: detail } : {}),
      age, phase, unfundedObligations: yearGaps, purchaseFunding, housingFunding,
      balances: { ...bal },
      withdrawals, cpp, oas, gis, ccb, rent,
      gisCategory: gisBasisOut?.category ?? 'unsupported',
      gisAnnualCutoff: gisBasisOut?.annualCutoff ?? 0,
      allowance: gisBasisOut?.allowance ?? 0,
      postFireIncome: pf.incomeCash, postFireIncomeTaxable: pfTaxable, postFireExpense: pf.expense,
      extraIncome: phase === 'accumulation' ? 0 : extraIncome,
      pension,
      tax, netCash, shortfall,
      propertyValue: prValue + ipTotal,
      fhsaBalance: fhsaBal,
      lockedRetirementBalance: lockedBal,
      nonRegBook: nonRegBookReal(),
      debtPayment, debtBalance,
      taxablePerPerson, taxBySource, taxableBySource,
      byPersonTax,
      taxCapability: canonical && !taxUnsupportedReason && phase !== 'accumulation' ? 'person' : 'legacyEstimate',
    })
    finalYearPeople = yearTaxPeople
  }

  const ipTotal = ips.reduce((s, p) => s + p.value, 0)
  const lastYearIdx = inputs.lifeExpectancy - inputs.currentAge
  // any property-linked mortgage still outstanding on a held property at
  // life expectancy — same components as the per-row debtBalance above,
  // which the generic debtStream-only figure used to omit (estate looked
  // richer than the balances/Monte Carlo charts, which do subtract it)
  const finalPropertyDebt =
    (prValue > 0 ? (prMortgage?.closingBalance[lastYearIdx] ?? 0) + unpaidPlannedMortgage : 0) +
    ips.reduce((s, p) => s + (p.value > 0 ? p.mortgage?.closingBalance[lastYearIdx] ?? 0 : 0), 0)
  const finalDebt = (debtStream.closingBalance[lastYearIdx] ?? 0) + finalPropertyDebt + unpaidSaleDebt
  // in the rare case life expectancy is reached before the FHSA's 15-year
  // clock or age 71 (it must mature by one of those), its balance is still
  // tax-free like an on-time rollover would have been
  const finalNetWorth = bal.tfsa + bal.rrsp + bal.nonReg + fhsaBal + lockedBal + prValue + ipTotal - finalDebt
  // deemed disposition at death: RRSP/RRIF fully taxable, gains half taxable;
  // TFSA and the principal residence pass tax-free
  const finalFactor = nominalFactor(inflation, inputs.lifeExpectancy - inputs.currentAge)
  const terminalNonReg = bal.nonReg > 0
    ? disposeHolding({ marketValue: toNominal(bal.nonReg, finalFactor), acb: nonRegBook }, toNominal(bal.nonReg, finalFactor)) : null
  const terminalProperties = ips.filter(p => p.value > 0).map(p =>
    disposeHolding({ marketValue: toNominal(p.value, finalFactor), acb: p.acb }, toNominal(p.value, finalFactor)))
  const terminalBasisUnknown = canonical?.accounts.some(account => account.kind === 'nonReg' && account.balance > 0 && account.acb.status !== 'known') ?? false
  const terminalCapitalUnsupported = terminalNonReg?.status !== 'ok' && terminalNonReg !== null ||
    terminalBasisUnknown || terminalProperties.some(item => item.status !== 'ok') ||
    ips.some(p => p.value > 0) || investmentSaleTaxUnsupported
  const nonRegGain = terminalNonReg?.status === 'ok' ? toReal(terminalNonReg.value.gain, finalFactor)
    : bal.nonReg > 0 ? bal.nonReg - toReal(nonRegBook, finalFactor) : 0
  const ipGain = ips.reduce((sum, p) => sum + (p.value > 0 ? p.value - toReal(p.acb, finalFactor) : 0), 0)
  const terminal = finalYearPeople.length > 0 ? terminalTax({
    province: inputs.province,
    people: finalYearPeople,
    remainingRegistered: bal.rrsp + lockedBal,
    // CRA includes an HBP balance still owed at death in the final return.
    // This year's instalment was already settled above, so only the rest is added.
    hbpOutstanding: hbpLoans.reduce((sum, loan) => sum + loan.nominalBalance, 0) / finalFactor,
    nonRegisteredGain: nonRegGain,
    investmentPropertyGain: ipGain,
    rules: rulesForCalendarYear(rules, baseCalendarYear + (inputs.lifeExpectancy - inputs.currentAge)),
  }) : null
  // probate applies to the net value of non-registered holdings and unsold
  // real estate (a registered mortgage against the property reduces the
  // probatable estate); RRSP/RRIF/TFSA bypass it via named beneficiaries
  const probateFee = probateTax(
    bal.nonReg + Math.max(0, prValue + ipTotal - finalPropertyDebt),
    inputs.province,
  )
  return {
    taxCapability: { status: canonical && !taxUnsupportedReason && inputs.fireAge <= inputs.currentAge ? 'person' : 'legacyEstimate',
      reason: taxUnsupportedReason ?? (inputs.fireAge > inputs.currentAge ? 'working-year tax uses an unverified marginal-rate approximation' : undefined) },
    /** BE-38 B1: which versioned pack priced every tax figure above. */
    taxRules,
    /** BE-38 B2: which versioned CCB pack and payment period priced every `ccb`. */
    benefitRules,
    capitalTaxLimit: investmentSaleTaxUnsupported ? 'investmentPropertySale'
      : nonRegLossTaxUnverified ? 'nonRegisteredLoss' : undefined,
    rows,
    unfundedObligations,
    success: depletedAge === null,
    depletedAge,
    finalNetWorth,
    // The terminal allocator still calls legacy incomeTax(). BE-43: for one
    // Quebec owner its simplified Quebec rules give a disclosed estimate rather
    // than nothing; a couple still has no owner-specific closing tax.
    terminalTaxStatus: terminal && !terminalCapitalUnsupported && rows.at(-1)?.phase !== 'accumulation' && (!canonical || canonical.people.length === 1) ? 'estimated' : 'unsupported',
    terminalTaxDisclosure: inputs.province === 'QC' ? 'quebecSimplified' : undefined,
    estateTax: terminal?.incrementalTax ?? Number.NaN,
    terminalOasRecovery: terminal?.oasRecoveryIncrement ?? Number.NaN,
    terminalRegisteredIncome: terminal?.registeredIncome ?? Number.NaN,
    terminalCapitalGainsIncome: terminal?.taxableCapitalGains ?? Number.NaN,
    probateFee,
    estateValue: terminal ? finalNetWorth - terminal.incrementalTax - probateFee : Number.NaN,
    rrspTax: terminal ? rrspTaxTotal + terminal.registeredTaxShare : Number.NaN,
  }
}
