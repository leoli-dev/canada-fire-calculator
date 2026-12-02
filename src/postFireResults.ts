import { PLAN_TAX_YEAR, type Inputs, type LegacyAnnualDetails, type ProjectionResult } from './engine'
import type { PostFireYear } from './engine/postFireCashFlows'
import { occurrenceIndices } from './engine/postFireCashFlows'

/** Preserve captured contract amounts; a rounded chart value cannot round-trip them. */
export function postFireDisplayAmount(item: PostFireYear['items'][number], details: LegacyAnnualDetails, scale: number) {
  return scale === 1 ? item.real : Number.isFinite(item.nominal) ? item.nominal : item.real * details.factor
}

export function incomeChartData(result: ProjectionResult, scale: (age: number) => number = () => 1) {
  const hasAmounts = result.rows.some(row => row.postFireIncome > 0 || row.postFireExpense > 0)
  return result.rows.filter(row => row.phase !== 'accumulation').map(row => {
    const k = scale(row.age)
    const sources = { ...row.withdrawals, cpp: row.cpp, oas: row.oas, gis: row.gis, ccb: row.ccb,
      rent: row.rent, extraIncome: row.extraIncome, pension: row.pension, postFireIncome: row.postFireIncome }
    return { ...Object.fromEntries(Object.entries(sources).map(([key, value]) => [key, Math.round(value * k)])) as Record<keyof typeof sources, number>,
      age: row.age, details: row.annualDetails,
      postFireIncome: row.postFireIncome * k,
      postFireExpense: -row.postFireExpense * k, tax: Math.round(row.tax * k), shortfall: Math.round(row.shortfall * k),
      // Surplus pensions/income remain cash, but are not spending demand.
      need: Math.round(((hasAmounts && row.annualDetails?.spendingTarget != null
        ? row.annualDetails.spendingTarget : row.netCash + row.shortfall) + row.tax) * k),
      total: Math.round(Object.values(sources).reduce((sum, value) => sum + value, 0) * k),
    }
  })
}

export function postFireTimeline(result: ProjectionResult, inputs: Inputs) {
  return (['income', 'expense'] as const).flatMap(kind =>
    (kind === 'income' ? inputs.postFireIncomes ?? [] : inputs.postFireExpenses ?? []).map(item => {
      const occurrences = result.rows.flatMap(row => (row.annualDetails?.postFire ?? [])
        .filter(value => value.id === item.id && value.kind === kind)
        .map(value => ({ ...value, age: row.age, year: row.annualDetails!.year })))
      // The engine omits zero amounts. Retain their recorded schedule and zero totals.
      const { indices } = occurrenceIndices(item, inputs)
      if (item.annualAmount === 0) for (const [ordinal, index] of indices.entries()) {
        const row = result.rows.find(row => row.age === inputs.currentAge + index)
        if (row && !occurrences.some(value => value.age === row.age)) occurrences.push({ id: item.id, kind, owner: item.owner,
          real: 0, nominal: 0, occurrence: ordinal + 1, occurrences: indices.length, age: row.age,
          year: row.annualDetails?.year ?? PLAN_TAX_YEAR + index })
      }
      return { item, kind, occurrences, real: occurrences.reduce((sum, value) => sum + value.real, 0),
        nominal: occurrences.reduce((sum, value) => sum + value.nominal, 0) }
    }))
}
