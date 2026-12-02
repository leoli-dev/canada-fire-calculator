import { Disclosure, StatusChip } from '../ui'
import { useTranslation } from 'react-i18next'
import { marginalRate, type Inputs, type ProjectionResult } from '../engine'
import { useCad } from '../format'
import { track } from '../analytics'
import { Jargon } from './Jargon'

/**
 * Audit-grade year-by-year breakdown of the retirement plan. Always in real
 * (today's) dollars — tax brackets are defined in real terms.
 */
export function YearTable(props: { result: ProjectionResult; inputs: Inputs }) {
  const { t } = useTranslation()
  const cad = useCad()
  const rows = props.result.rows.filter((r) => r.phase !== 'accumulation')
  if (rows.length === 0) return null
  const hasGis = rows.some((r) => r.gis > 0)
  const hasCcb = rows.some((r) => r.ccb > 0)
  const hasRent = rows.some((r) => r.rent > 0)
  const hasExtra = rows.some((r) => r.extraIncome > 0)
  const hasDebt = rows.some((r) => r.debtPayment > 0 || r.debtBalance > 0)

  return (
    <Disclosure className="chart-card collapsible"
      onToggle={(e) => e.currentTarget.open && track('panel_open', { panel: 'year_table' })}>
      <summary><h3>{t('yearTableTitle')}</h3></summary>
      <p className="hint"><Jargon text={t('yearTableNote')} /></p>
      <div className="table-scroll">
        <table className="compare-table year-table">
          <thead>
            <tr>
              <th>{t('colAge')}</th>
              <th>{t('rrsp')}</th>
              <th>{t('nonReg')}</th>
              <th>{t('tfsa')}</th>
              <th>{t('cppLabel')}</th>
              <th>{t('oasLabel')}</th>
              {hasGis && <th><Jargon text={t('gisLabel')} /></th>}
              {hasCcb && <th><Jargon text={t('ccbLabel')} /></th>}
              {hasRent && <th><Jargon text={t('rentLabel')} /></th>}
              {hasExtra && <th><Jargon text={t('extraIncomeLabel')} /></th>}
              <th>{t('postFireIncomeLabel')}</th>
              <th>{t('postFireExpenseLabel')}</th>
              <th>{t('colGross')}</th>
              <th>{t('taxLabel')}</th>
              {hasDebt && <th><Jargon text={t('debtPaymentCol')} /></th>}
              <th>{t('colNet')}</th>
              <th>{t('colTaxable')}</th>
              <th>{t('colMarginal')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const gross =
                r.withdrawals.rrsp + r.withdrawals.nonReg + r.withdrawals.tfsa +
                r.cpp + r.oas + r.gis + r.ccb + r.rent + r.extraIncome + r.postFireIncome
              const rate = marginalRate(r.taxablePerPerson, props.inputs.province)
              return (
                <tr key={r.age} className={r.phase === 'pension' ? '' : 'bridge-row'}>
                  <td>
                    {r.age}
                    {r.shortfall > 1 && <StatusChip className="tag poor-tag">!</StatusChip>}
                  </td>
                  <td className="num">{cad(r.withdrawals.rrsp)}</td>
                  <td className="num">{cad(r.withdrawals.nonReg)}</td>
                  <td className="num">{cad(r.withdrawals.tfsa)}</td>
                  <td className="num">{cad(r.cpp)}</td>
                  <td className="num">{cad(r.oas)}</td>
                  {hasGis && <td className="num" data-testid={`year-gis-${r.age}`}>{cad(r.gis)}</td>}
                  {hasCcb && <td className="num">{cad(r.ccb)}</td>}
                  {hasRent && <td className="num">{cad(r.rent)}</td>}
                  {hasExtra && <td className="num">{cad(r.extraIncome)}</td>}
                  <td className="num">{cad(r.postFireIncome)}</td>
                  <td className="num">{cad(r.postFireExpense)}</td>
                  <td className="num strong">{cad(gross)}</td>
                  <td className="num">{cad(r.tax)}</td>
                  {hasDebt && <td className="num">{cad(r.debtPayment)}</td>}
                  <td className="num strong">{cad(r.netCash)}</td>
                  <td className="num">{cad(r.taxablePerPerson)}</td>
                  <td className="num">{(rate * 100).toFixed(1)}%</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Disclosure>
  )
}
