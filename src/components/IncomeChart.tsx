import { incomeChartData, postFireDisplayAmount } from '../postFireResults'
import { ChartLegend, useChartSeries, type ChartSeries } from './ChartLegend'
import { useChartColors } from '../chartColors'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  ReferenceLine,
  Rectangle,
} from 'recharts'
import type { ProjectionResult } from '../engine'
import { useCad, useCadCompact, useCadDetail } from '../format'
import { Jargon } from './Jargon'
import { useStore } from '../store'
import { Button, Segmented } from '../ui'


export function IncomeChart(props: {
  result: ProjectionResult
  fireAge: number
  /** Real values are today's dollars; the nominal view grows them from currentAge at this rate. */
  basis: { inflation: number; currentAge: number }
  itemNames?: Record<string, string>
}) {
  const { t, i18n } = useTranslation()
  const COLORS = useChartColors()
  const id = useId().replace(/:/g, '')
  const [plotWidth, setPlotWidth] = useState(0)
  const { hidden, toggle } = useChartSeries()
  const cad = useCad()
  const detailCad = useCadDetail()
  const cadTick = useCadCompact()
  const displayMode = useStore(s => s.displayMode)
  const setDisplayMode = useStore(s => s.setDisplayMode)
  const { inflation, currentAge } = props.basis
  // The data and the note below the chart read the same basis, so they cannot disagree.
  const k = displayMode === 'nominal' ? (age: number) => (1 + inflation) ** (age - currentAge) : () => 1
  const rate = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 2 }).format(inflation)
  const data = incomeChartData(props.result, k)

  const hasPostFireIncome = data.some(d => d.postFireIncome > 0)
  const hasPostFireExpense = data.some(d => d.postFireExpense < 0)
  const hasGis = data.some((d) => d.gis > 0)
  const hasCcb = data.some((d) => d.ccb > 0)
  const hasRent = data.some((d) => d.rent > 0)
  const hasExtra = data.some((d) => d.extraIncome > 0)
  const hasPension = data.some((d) => d.pension > 0)
  const hasShortfall = data.some((d) => d.shortfall > 0)

  const series: ChartSeries[] = [
    { key: 'rrsp', label: t('rrsp'), color: COLORS.rrsp },
    { key: 'nonReg', label: t('nonReg'), color: COLORS.nonReg },
    { key: 'tfsa', label: t('tfsa'), color: COLORS.tfsa },
    { key: 'cpp', label: t('cppLabel'), color: COLORS.cpp },
    { key: 'oas', label: t('oasLabel'), color: COLORS.oas },
    { key: 'need', label: t('incomeNeed'), color: COLORS.need },
    { key: 'tax', label: t('taxLabel'), color: COLORS.tax },
    ...(hasPension ? [{ key: 'pension', label: t('pensionLabel'), color: COLORS.pension }] : []),
    ...(hasGis ? [{ key: 'gis', label: t('gisLabel'), color: COLORS.gis }] : []),
    ...(hasCcb ? [{ key: 'ccb', label: t('ccbLabel'), color: COLORS.ccb }] : []),
    ...(hasRent ? [{ key: 'rent', label: t('rentLabel'), color: COLORS.rent }] : []),
    ...(hasExtra ? [{ key: 'extraIncome', label: t('extraIncomeLabel'), color: COLORS.extraIncome }] : []),
    ...(hasPostFireIncome ? [{ key: 'postFireIncome', label: t('postFireIncomeLabel'), color: COLORS.postFireIncome }] : []),
    ...(hasPostFireExpense ? [{ key: 'postFireExpense', label: t('postFireExpenseLabel'), color: COLORS.postFireExpense }] : []),
    ...(hasShortfall ? [{ key: 'shortfall', label: t('incomeShortfall'), color: COLORS.shortfall }] : []),
  ]

  if (data.length === 0) return null

  const gap = data.reduce((worst, d) => (d.shortfall > worst.shortfall ? d : worst), data[0])
  const summary = t('incomeChartSummary', {
    startAge: data[0].age, endAge: data[data.length - 1].age,
    covered: data.filter((d) => d.shortfall <= 0).length, years: data.length,
  }) + (hasShortfall ? ' ' + t('incomeChartSummaryGap', { gap: cad(gap.shortfall), age: gap.age }) : '')

  const peakExpense = data.reduce((peak, row) => row.postFireExpense < peak.postFireExpense ? row : peak, data[0])
  const postFireSummary = (hasPostFireIncome ? ' ' + t('postFire.incomeSummary', { count: data.filter(row => row.postFireIncome > 0).length }) : '') +
    (hasPostFireExpense ? ' ' + t('postFire.expenseSummary', { age: peakExpense.age, amount: detailCad(-peakExpense.postFireExpense) }) : '')
  // Half a real year at each endpoint keeps the entire 62%-year bar inside the plot.
  // Keep the item-free domain unchanged; its area charts do not need this padding.
  const ageDomain = hasPostFireExpense || data.length === 1
    ? [data[0].age - .5, data[data.length - 1].age + .5]
    : [data[0].age, data[data.length - 1].age]
  const yearWidth = Math.max(0, plotWidth - 66) / Math.max(1, ageDomain[1] - ageDomain[0])
  const ageTickStep = Math.max(1, Math.ceil((data[data.length - 1].age - data[0].age) / 7))
  const ageTicks = data.filter((_, index) => index % ageTickStep === 0 || index === data.length - 1).map(row => row.age)
  const lowerBound = Math.floor(Math.min(...data.map(row => row.postFireExpense)) * 1.15 / 1000) * 1000
  const positivePeak = Math.max(...data.map(row => Math.max(row.total + row.shortfall, row.need, row.tax)))
  const tickMagnitude = 10 ** Math.floor(Math.log10(Math.max(1, positivePeak / 3)))
  const positiveStep = Math.ceil(positivePeak * 1.05 / 3 / tickMagnitude) * tickMagnitude
  const upperBound = Math.max(1, positiveStep * 3)
  function ChartTooltip({ active, label }: { active?: boolean; label?: number }) {
    const row = data.find(row => row.age === Number(label))
    if (!active || !row) return null
    return <div className="chart-tooltip income-chart-tooltip"><p>{row.age}</p><p>{t('total')}：{cad(row.total)}</p>
      {series.map(source => <div key={source.key}>
        <p className="chart-tooltip-source" style={{ '--series-color': source.color } as React.CSSProperties}>{source.label}：{(source.key === 'postFireIncome' || source.key === 'postFireExpense' ? detailCad : cad)(Math.abs(row[source.key as keyof typeof row] as number))}</p>
        {(source.key === 'postFireIncome' || source.key === 'postFireExpense') && row.details?.postFire.filter(item => item.kind === (source.key === 'postFireIncome' ? 'income' : 'expense')).map(item =>
          <p className="post-fire-tooltip-item" key={item.kind + item.id}>{props.itemNames?.[`${item.kind}.${item.id}`] ?? item.id} · {t(item.kind === 'expense' ? 'postFire.expense.title' : 'postFire.income.title')}：{detailCad(postFireDisplayAmount(item, row.details!, k(row.age)))}</p>)}
      </div>)}
    </div>
  }

  return (
    <div className="chart-card">
      <div className="chart-heading"><h3 id={`${id}-title`}>{t('incomeChartTitle')}</h3>
      <Segmented className="chart-basis" aria-label={t('displayModeLabel')} data-testid="income-chart-basis">
        <Button size="sm" aria-pressed={displayMode === 'real'} onClick={() => setDisplayMode('real')}>{t('ui.results.basisReal')}</Button>
        <Button size="sm" aria-pressed={displayMode === 'nominal'} onClick={() => setDisplayMode('nominal')}>{t('ui.results.basisNominal')}</Button>
      </Segmented>
      <ChartLegend title={t('incomeChartTitle')} series={series} hidden={hidden} toggle={toggle} />
      </div>
      {/* FE-45: the chart is one image to assistive tech, described in words. */}
      {hasShortfall && <p className="chart-shortfall" data-testid="income-unfunded">{t('ui.results.unfunded', { age: data.find(row => row.shortfall > 0)!.age })}</p>}
      <p className="sr-only" id={`${id}-summary`}>{summary}{postFireSummary}</p>
      <div className="chart-plot" role="img" aria-labelledby={`${id}-title`} aria-describedby={`${id}-summary`}>
      <ResponsiveContainer width="100%" height="100%" onResize={width => setPlotWidth(Math.round(width))}>
        <ComposedChart barSize={yearWidth * .62} data={data} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
          <defs><pattern id={`${id}-shortfall`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="8" height="8" fill={COLORS.shortfallTint} /><line x1="0" y1="0" x2="0" y2="8" stroke={COLORS.shortfall} strokeWidth="2" />
          </pattern></defs>
          {hasShortfall && <ReferenceLine x={data.find(row => row.shortfall > 0)!.age} stroke={COLORS.shortfall} strokeDasharray="2 3" />}
          <CartesianGrid stroke={COLORS.grid} strokeDasharray="3 3" strokeOpacity={0.4} />
          <XAxis stroke={COLORS.axis} dataKey="age" type="number" allowDecimals={false}
            domain={ageDomain}
            ticks={hasPostFireExpense ? ageTicks : undefined}
            tickCount={6} minTickGap={24} />
          <YAxis domain={hasPostFireExpense ? [lowerBound, upperBound] : [0, 'auto']}
            ticks={hasPostFireExpense ? [lowerBound, 0, positiveStep, positiveStep * 2, upperBound] : undefined}
            stroke={COLORS.axis} tickFormatter={(v: number) => cadTick(v)} width={58} tick={{ fontSize: 12 }} />
          <Tooltip includeHidden content={ChartTooltip} />
          {hasPostFireExpense && <ReferenceLine y={0} stroke={COLORS.zero} />}
          <Line dataKey="total" name={t('total')} stroke="none" dot={false}
            activeDot={false} legendType="none" />
          <Area hide={hidden.has('rrsp')} dataKey="rrsp" stackId="1" name={t('rrsp')} stroke={COLORS.rrsp} fill={COLORS.rrsp} fillOpacity={0.55} />
          <Area hide={hidden.has('nonReg')} dataKey="nonReg" stackId="1" name={t('nonReg')} stroke={COLORS.nonReg} fill={COLORS.nonReg} fillOpacity={0.55} />
          <Area hide={hidden.has('tfsa')} dataKey="tfsa" stackId="1" name={t('tfsa')} stroke={COLORS.tfsa} fill={COLORS.tfsa} fillOpacity={0.55} />
          {hasPension && (
            <Area hide={hidden.has('pension')} dataKey="pension" stackId="1" name={t('pensionLabel')} stroke={COLORS.pension} fill={COLORS.pension} fillOpacity={0.55} />
          )}
          <Area hide={hidden.has('cpp')} dataKey="cpp" stackId="1" name={t('cppLabel')} stroke={COLORS.cpp} fill={COLORS.cpp} fillOpacity={0.55} />
          <Area hide={hidden.has('oas')} dataKey="oas" stackId="1" name={t('oasLabel')} stroke={COLORS.oas} fill={COLORS.oas} fillOpacity={0.55} />
          {hasGis && (
            <Area hide={hidden.has('gis')} dataKey="gis" stackId="1" name={t('gisLabel')} stroke={COLORS.gis} fill={COLORS.gis} fillOpacity={0.55} />
          )}
          {hasCcb && (
            <Area hide={hidden.has('ccb')} dataKey="ccb" stackId="1" name={t('ccbLabel')} stroke={COLORS.ccb} fill={COLORS.ccb} fillOpacity={0.55} />
          )}
          {hasRent && (
            <Area hide={hidden.has('rent')} dataKey="rent" stackId="1" name={t('rentLabel')} stroke={COLORS.rent} fill={COLORS.rent} fillOpacity={0.55} />
          )}
          {hasExtra && (
            <Area hide={hidden.has('extraIncome')} dataKey="extraIncome" stackId="1" name={t('extraIncomeLabel')} stroke={COLORS.extraIncome} fill={COLORS.extraIncome} fillOpacity={0.55} />
          )}
          {hasPostFireIncome && <Area hide={hidden.has('postFireIncome')} dataKey="postFireIncome" stackId="1" name={t('postFireIncomeLabel')} stroke={COLORS.postFireIncome} fill={COLORS.postFireIncome} fillOpacity={0.85} />}
          {/* Negative Rectangle heights invert the physical corners: round the below-zero end. */}
          {hasPostFireExpense && <Bar hide={hidden.has('postFireExpense')} dataKey="postFireExpense" name={t('postFireExpenseLabel')} fill={COLORS.postFireExpense} radius={[4, 4, 0, 0]}
            shape={(raw: unknown) => {
              const bar = raw as { payload: { age: number }; y: number; height: number; fill: string }
              // Recharts rounds numeric bar offsets and can size them from multi-year ticks.
              // Use the same numeric age scale as the axis for an exact year-centered shape.
              return <Rectangle x={58 + (bar.payload.age - ageDomain[0]) * yearWidth - yearWidth * .31}
                y={bar.y} width={yearWidth * .62} height={bar.height} fill={bar.fill} radius={[4, 4, 0, 0]} />
            }} />}
          {hasShortfall && (
            <Area hide={hidden.has('shortfall')} dataKey="shortfall" stackId="1" name={t('incomeShortfall')} stroke={COLORS.shortfall} fill={`url(#${id}-shortfall)`} fillOpacity={1} />
          )}
          <Line hide={hidden.has('need')} dataKey="need" name={t('incomeNeed')} stroke={COLORS.need} strokeWidth={2} strokeDasharray="2 3" dot={false} />
          <Line hide={hidden.has('tax')} dataKey="tax" name={t('taxLabel')} stroke={COLORS.tax} strokeWidth={2} strokeDasharray="5 3" dot={false} />
        </ComposedChart>
      </ResponsiveContainer>
      </div>
      <p className="chart-currency">{displayMode === 'nominal' ? t('ui.results.basisNominalNote', { rate }) : t('ui.results.basisRealNote')}</p>
      <p className="hint"><Jargon text={t('incomeChartNote')} /></p>
      {hasPostFireExpense && <p className="hint">{t('postFire.chartNote')}</p>}
    </div>
  )
}
