import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Inputs, ProjectionResult } from '../engine'
import { useCadDetail } from '../format'
import { postFireTimeline } from '../postFireResults'
import { Button } from '../ui'
import './PostFireCashFlowsCard.css'

/** E can pass this destination to its annual-sheet open/jump action once admitted. */
export interface PostFireAnnualDestination { year: number; rowId: string }
export function PostFireCashFlowsCard({ result, inputs, onOpenAnnual }: {
  result: ProjectionResult; inputs: Inputs; onOpenAnnual?: (destination: PostFireAnnualDestination) => void
}) {
  const { t } = useTranslation()
  const cad = useCadDetail()
  const id = useId()
  const axisRef = useRef<HTMLDivElement>(null)
  const [trackWidth, setTrackWidth] = useState(0)
  const rows = postFireTimeline(result, inputs)
  useLayoutEffect(() => {
    const axis = axisRef.current
    if (!axis || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setTrackWidth(entries[0].contentRect.width))
    observer.observe(axis)
    return () => observer.disconnect()
  }, [rows.length > 0])
  if (!rows.length) return null
  const income = rows.filter(row => row.kind === 'income')
  const expenses = rows.filter(row => row.kind === 'expense')
  const peak = result.rows.reduce((peak, row) => row.postFireExpense > (peak?.postFireExpense ?? 0) ? row : peak, undefined as ProjectionResult['rows'][number] | undefined)
  const owner = (value: 'self' | 'partner') => t(value === 'self' ? 'postFire.ownerSelf' : 'postFire.ownerPartner')
  const ticks = [...new Set([inputs.fireAge, ...Array.from({ length: Math.floor((inputs.lifeExpectancy - inputs.fireAge) / 5) }, (_, index) => inputs.fireAge + (index + 1) * 5), inputs.lifeExpectancy])]
  const x = (age: number) => 8 + (age - inputs.fireAge) / Math.max(1, inputs.lifeExpectancy - inputs.fireAge) * 584
  // Reserve both endpoint labels first, then admit only interior labels with room.
  const labelWidth = (age: number) => String(age).length * 8
  const labelStart = (age: number) => x(age) / 600 * trackWidth - (age === inputs.fireAge ? 0 : age === inputs.lifeExpectancy ? labelWidth(age) : labelWidth(age) / 2)
  let previousEnd = labelStart(inputs.fireAge) + labelWidth(inputs.fireAge)
  const labelTicks = ticks.filter(age => {
    if (age === inputs.fireAge || age === inputs.lifeExpectancy) return true
    const start = labelStart(age), end = start + labelWidth(age)
    if (start < previousEnd + 8 || end + 8 > labelStart(inputs.lifeExpectancy)) return false
    previousEnd = end
    return true
  })
  return <section className="chart-card post-fire-results" aria-labelledby={`${id}-title`}>
    <div className="chart-heading"><h3 id={`${id}-title`}>{t('postFire.card.title')}</h3><span>{t('postFire.card.count', { count: rows.length })}</span></div>
    <div className="post-fire-timeline">
      {rows.map(row => <div className={`post-fire-timeline-row ${row.kind}`} key={`${row.kind}.${row.item.id}`}>
        <span className="post-fire-timeline-name">{row.kind === 'income' ? '+' : '−'} {row.item.name}</span>
        <div className="post-fire-timeline-track" aria-hidden="true"><svg viewBox="0 0 600 28" preserveAspectRatio="none" aria-hidden="true">
          {ticks.map(age => <line key={age} x1={x(age)} x2={x(age)} y1="0" y2="28" />)}
          <line x1="8" x2="592" y1="14" y2="14" />
        </svg>
        {row.occurrences.map((value, index) => {
          const gap = Math.min(value.age - (row.occurrences[index - 1]?.age ?? -Infinity), (row.occurrences[index + 1]?.age ?? Infinity) - value.age)
          const spacing = gap / Math.max(1, inputs.lifeExpectancy - inputs.fireAge) * 584 / 6
          return <span className="post-fire-timeline-marker" key={value.age} style={{ left: `${x(value.age) / 6}%`, width: Number.isFinite(spacing) ? `min(8px, calc(${spacing}% - 1.5px))` : '8px' }} />
        })}</div>
        <span className="post-fire-timeline-total">{t('postFire.card.rowTotal', { count: row.occurrences.length, amount: cad(row.nominal) })}</span>
        {onOpenAnnual && row.occurrences[0] && <Button variant="ghost" className="post-fire-timeline-open" type="button" aria-label={t('postFire.card.open', { name: row.item.name })} onClick={() => onOpenAnnual({ year: row.occurrences[0].year, rowId: `postFire${row.kind === 'income' ? 'Income' : 'Expense'}.${row.item.id}` })} />}
      </div>)}
      <div className="post-fire-timeline-axis" aria-hidden="true"><div ref={axisRef}>{labelTicks.map(age => <span key={age} style={{ left: `${x(age) / 6}%`, transform: age === inputs.fireAge ? 'none' : age === inputs.lifeExpectancy ? 'translateX(-100%)' : 'translateX(-50%)' }}>{age}</span>)}</div></div>
    </div>
    <dl className="post-fire-totals">
      <div><dt>{t('postFire.card.incomeTotal')}</dt><dd>{cad(income.reduce((sum, row) => sum + row.real, 0))}</dd></div>
      <div><dt>{t('postFire.card.taxableTotal')}</dt><dd>{cad(result.rows.reduce((sum, row) => sum + row.postFireIncomeTaxable, 0))}</dd></div>
      <div><dt>{t('postFire.card.expenseTotal')}</dt><dd>{cad(expenses.reduce((sum, row) => sum + row.real, 0))}</dd></div>
      <div><dt>{t('postFire.card.peak')}</dt><dd>{peak ? t('postFire.card.peakValue', { age: peak.age, amount: cad(peak.postFireExpense) }) : '—'}</dd></div>
    </dl>
    <p className="hint">{t('postFire.card.basis')}</p>
    {!onOpenAnnual && <p className="hint">{t('postFire.card.annualPending')}</p>}
    <div className="sr-only"><table><caption>{t('postFire.card.title')}</caption><thead><tr>{['name', 'type', 'owner', 'ages', 'countColumn', 'nominal', 'real'].map(key => <th key={key} scope="col">{t(`postFire.card.${key}`)}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={`${row.kind}.${row.item.id}`}><th scope="row">{row.item.name}</th><td>{t(`postFire.${row.kind}.title`)}</td><td>{owner(row.item.owner)}</td><td>{row.occurrences.map(value => value.age + (row.item.owner === 'partner' && inputs.partner ? inputs.partner.currentAge - inputs.currentAge : 0)).join(', ')}</td><td>{row.occurrences.length}</td><td>{cad(row.nominal)}</td><td>{cad(row.real)}</td></tr>)}</tbody>
    </table></div>
  </section>
}
