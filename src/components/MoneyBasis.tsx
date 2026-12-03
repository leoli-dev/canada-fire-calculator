import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { track } from '../analytics'
import type { DisplayMode } from '../store'
import { Button, Segmented } from '../ui'

/** Real values are today's dollars; the nominal view grows them from currentAge at this rate. */
export type MoneyBasis = { inflation: number; currentAge: number }

/**
 * One view's local money basis. The plotted scale and the note under the view
 * come from the same local state, so they cannot disagree or alter other views.
 */
export function useMoneyBasis({ inflation, currentAge, initialMode = 'real' }: MoneyBasis & { initialMode?: DisplayMode }) {
  const { t, i18n } = useTranslation()
  const [mode, setLocalMode] = useState<DisplayMode>(initialMode)
  const setMode = (next: DisplayMode) => {
    if (next !== mode) track('display_mode_change', { mode: next })
    setLocalMode(next)
  }
  const k = mode === 'nominal' ? (age: number) => (1 + inflation) ** (age - currentAge) : () => 1
  const rate = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 2 }).format(inflation)
  const note = mode === 'nominal' ? t('ui.results.basisNominalNote', { rate }) : t('ui.results.basisRealNote')
  return { mode, setMode, k, note }
}

/** Pure controlled money basis toggle for one chart or dialog view. */
export function MoneyBasisToggle({
  chart,
  mode,
  onChange,
  testId,
}: {
  chart: string
  mode: DisplayMode
  onChange: (mode: DisplayMode) => void
  testId?: string
}) {
  const { t } = useTranslation()
  return <Segmented className="chart-basis" aria-label={t('ui.results.basisGroup', { chart })} data-testid={testId}>
    <Button size="sm" aria-pressed={mode === 'real'} onClick={() => onChange('real')}>{t('ui.results.basisReal')}</Button>
    <Button size="sm" aria-pressed={mode === 'nominal'} onClick={() => onChange('nominal')}>{t('ui.results.basisNominal')}</Button>
  </Segmented>
}
