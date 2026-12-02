import type { Inputs, PostFireExpense, PostFireIncome, PostFireSchedule } from './types'
import type { ValidationIssue } from './validate'
import { nominalFactor } from './capitalGains'

export const POST_FIRE_LIMITS = { items: 20, ages: 60, everyYears: 50, name: 60 } as const
export const POST_FIRE_DEFAULTS = { annualAmount: 0, owner: 'self', indexedToInflation: false, taxable: true } as const
type Item = PostFireIncome | PostFireExpense

export function defaultPostFireSchedule(inputs: Inputs, owner: Item['owner'] = 'self'): PostFireSchedule {
  const offset = owner === 'partner' && inputs.partner ? inputs.partner.currentAge - inputs.currentAge : 0
  return { mode: 'range', fromAge: inputs.fireAge + offset,
    toAge: Math.min(inputs.fireAge + 10, inputs.lifeExpectancy) + offset, everyYears: 1 }
}

/** The caller supplies the localized name, keeping the engine independent of i18n. */
export function createPostFireIncome(inputs: Inputs, name: string): PostFireIncome {
  return { ...POST_FIRE_DEFAULTS, id: `pfi_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`, name,
    schedule: defaultPostFireSchedule(inputs) }
}
export function createPostFireExpense(inputs: Inputs, name: string): PostFireExpense {
  return { id: `pfe_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`, name,
    owner: POST_FIRE_DEFAULTS.owner, annualAmount: POST_FIRE_DEFAULTS.annualAmount, schedule: defaultPostFireSchedule(inputs) }
}

export function scheduledAges(schedule: PostFireSchedule): number[] {
  if (schedule.mode === 'list') return [...new Set(schedule.ages)].sort((a, b) => a - b)
  const { fromAge, toAge, everyYears } = schedule
  // Invalid numeric schedules must never hang direct projection or validation.
  if (![fromAge, toAge, everyYears].every(Number.isFinite) || !Number.isInteger(everyYears) || everyYears < 1 || fromAge > toAge) return []
  const count = Math.floor((toAge - fromAge) / everyYears) + 1
  // Every semantically valid plan has fewer than 1,000 annual ages. Bound malformed imports too.
  if (count > 1000) return []
  return Array.from({ length: count }, (_, index) => fromAge + index * everyYears)
}

export function occurrenceIndices(item: Item, inputs: Inputs): { indices: number[]; outOfWindow: number[] } {
  const indices: number[] = [], outOfWindow: number[] = []
  const currentAge = item.owner === 'partner' ? inputs.partner?.currentAge : inputs.currentAge
  for (const age of scheduledAges(item.schedule)) {
    const t = age - (currentAge ?? NaN)
    if (Number.isInteger(t) && t >= inputs.fireAge - inputs.currentAge && t <= inputs.lifeExpectancy - inputs.currentAge) indices.push(t)
    else outOfWindow.push(age)
  }
  return { indices, outOfWindow }
}

export interface PostFireYear {
  incomeCash: number
  incomeTaxableByPerson: [number, number]
  expense: number
  items: { id: string; kind: 'income' | 'expense'; owner: Item['owner']; real: number; nominal: number;
    taxable?: boolean; occurrence: number; occurrences: number }[]
}
const emptyYear = (): PostFireYear => ({ incomeCash: 0, incomeTaxableByPerson: [0, 0], expense: 0, items: [] })

/** Expand once per projection, rather than once per year and withdrawal solve. */
export function preparePostFire(inputs: Inputs, options: { captureItems?: boolean } = {}) {
  const years = new Map<number, PostFireYear>()
  for (const kind of ['income', 'expense'] as const) {
    for (const item of (kind === 'income' ? inputs.postFireIncomes : inputs.postFireExpenses) ?? []) {
      if (!(item.annualAmount > 0) || !Number.isFinite(item.annualAmount)) continue
      const { indices } = occurrenceIndices(item, inputs)
      indices.forEach((t, index) => {
        const year = years.get(t) ?? emptyYear()
        const factor = nominalFactor(inputs.inflation ?? .021, t)
        const income = kind === 'income' ? item as PostFireIncome : undefined
        const real = income?.indexedToInflation ? item.annualAmount : item.annualAmount / factor
        if (income) {
          year.incomeCash += real
          if (income.taxable) year.incomeTaxableByPerson[item.owner === 'self' ? 0 : 1] += real
        } else year.expense += real
        if (options.captureItems !== false) year.items.push({ id: item.id, kind, owner: item.owner, real, nominal: income?.indexedToInflation ? real * factor : item.annualAmount,
          ...(income ? { taxable: income.taxable } : {}), occurrence: index + 1, occurrences: indices.length })
        years.set(t, year)
      })
    }
  }
  return { at: (t: number, fireAge = inputs.fireAge): PostFireYear =>
    t < fireAge - inputs.currentAge ? emptyYear() : years.get(t) ?? emptyYear() }
}
export function postFireYear(inputs: Inputs, t: number, fireAge = inputs.fireAge): PostFireYear {
  return preparePostFire({ ...inputs, fireAge }).at(t, fireAge)
}

/** The FIRE-assets solver moves currentAge to FIRE but keeps balances and
 * spending in the original base year's real CAD. Like rolled nominal debt
 * payments, fixed contract amounts must first lose the intervening inflation.
 * This is a detached solver snapshot; the recorded contracts stay unchanged. */
export function rebasePostFireAmounts(inputs: Inputs, years: number): Pick<Inputs, 'postFireIncomes' | 'postFireExpenses'> {
  const factor = nominalFactor(inputs.inflation ?? .021, years)
  return {
    ...(inputs.postFireIncomes === undefined ? {} : { postFireIncomes: inputs.postFireIncomes.map(item =>
      item.indexedToInflation ? item : { ...item, annualAmount: item.annualAmount / factor }) }),
    ...(inputs.postFireExpenses === undefined ? {} : { postFireExpenses: inputs.postFireExpenses.map(item =>
      ({ ...item, annualAmount: item.annualAmount / factor })) }),
  }
}

export function postFireSkipped(inputs: Inputs, fireAge: number): { id: string; ages: number[] }[] {
  return [...(inputs.postFireIncomes ?? []), ...(inputs.postFireExpenses ?? [])].flatMap(item => {
    const current = item.owner === 'self' ? inputs.currentAge : inputs.partner?.currentAge
    const ages = scheduledAges(item.schedule).filter(age => current !== undefined && age - current < fireAge - inputs.currentAge)
    return ages.length ? [{ id: item.id, ages }] : []
  })
}

export function validatePostFireCashFlows(inputs: Inputs): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const add = (field: string, key: string, severity: ValidationIssue['severity'] = 'error', params?: ValidationIssue['params']) => issues.push({ field, key, severity, ...(params ? { params } : {}) })
  for (const field of ['postFireIncomes', 'postFireExpenses'] as const) {
    const items = inputs[field] ?? []
    if (items.length > POST_FIRE_LIMITS.items) add(field, 'valPostFireTooMany')
    items.forEach((item, index) => {
      const path = `${field}.${index}`
      if (!item.name.trim()) add(`${path}.name`, 'valPostFireNameEmpty')
      if (item.name.trim().length > POST_FIRE_LIMITS.name) add(`${path}.name`, 'valPostFireNameLong')
      if (!Number.isFinite(item.annualAmount) || item.annualAmount < 0) add(`${path}.annualAmount`, 'valNegative')
      if (item.annualAmount === 0) add(`${path}.annualAmount`, 'valPostFireZero', 'warning')
      if (item.owner === 'partner' && !inputs.partner) add(`${path}.owner`, 'valPostFireOwnerMissing')
      const schedule = item.schedule
      const ages = schedule.mode === 'list' ? schedule.ages : [schedule.fromAge, schedule.toAge]
      const ageField = schedule.mode === 'list' ? 'ages' : 'fromAge'
      if (schedule.mode === 'range') {
        if (!Number.isInteger(schedule.everyYears) || schedule.everyYears < 1 || schedule.everyYears > POST_FIRE_LIMITS.everyYears)
          add(`${path}.schedule.everyYears`, 'valPostFireStep')
        if (schedule.toAge < schedule.fromAge) add(`${path}.schedule.toAge`, 'valExtraToBeforeFrom')
        for (const key of ['fromAge', 'toAge'] as const) if (!Number.isInteger(schedule[key])) add(`${path}.schedule.${key}`, 'valPostFireAgeInteger')
      } else {
        if (!ages.length) add(`${path}.schedule.ages`, 'valPostFireListEmpty')
        if (ages.length > POST_FIRE_LIMITS.ages) add(`${path}.schedule.ages`, 'valPostFireTooMany')
        if (ages.some(age => !Number.isInteger(age))) add(`${path}.schedule.ages`, 'valPostFireAgeInteger')
      }
      const offset = item.owner === 'partner' && inputs.partner ? inputs.partner.currentAge - inputs.currentAge : 0
      // The last actual payment can precede an unused range endpoint. Compute
      // the boundary directly so malformed huge ranges cannot bypass errors.
      const occurrences = schedule.mode === 'range' && Number.isInteger(schedule.everyYears) && schedule.everyYears > 0 && schedule.toAge >= schedule.fromAge
        ? [schedule.fromAge, schedule.fromAge + Math.floor((schedule.toAge - schedule.fromAge) / schedule.everyYears) * schedule.everyYears]
        : scheduledAges(schedule)
      const before = occurrences.find(age => age < inputs.fireAge + offset)
      const after = occurrences.find(age => age > inputs.lifeExpectancy + offset)
      if (before !== undefined) add(`${path}.schedule.${ageField}`, 'valPostFireBeforeFire', 'error',
        { age: before, fireAge: inputs.fireAge + offset, context: item.owner })
      if (after !== undefined) add(`${path}.schedule.${schedule.mode === 'list' ? 'ages' : 'toAge'}`, 'valPostFireAfterHorizon', 'error',
        { age: after, maxAge: inputs.lifeExpectancy + offset, context: item.owner })
      if (!occurrenceIndices(item, inputs).indices.length) add(`${path}.schedule`, 'valPostFireNoOccurrence', 'warning')
    })
  }
  return issues
}
