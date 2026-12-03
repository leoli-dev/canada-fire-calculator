import { useTranslation } from 'react-i18next'
import { useStore } from '../store'
import { Button, Segmented } from '../ui'

/** Real values are today's dollars; the nominal view grows them from currentAge at this rate. */
export type MoneyBasis = { inflation: number; currentAge: number }

/**
 * One chart's view of the shared money basis. The plotted scale and the note
 * under the chart come from the same setting, so they cannot disagree.
 */
export function useMoneyBasis({ inflation, currentAge }: MoneyBasis) {
  const { t, i18n } = useTranslation()
  const mode = useStore(s => s.displayMode)
  const k = mode === 'nominal' ? (age: number) => (1 + inflation) ** (age - currentAge) : () => 1
  const rate = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 2 }).format(inflation)
  const note = mode === 'nominal' ? t('ui.results.basisNominalNote', { rate }) : t('ui.results.basisRealNote')
  return { mode, k, note }
}

/** Writes the global displayMode, so every chart, the app bar and the annual sheet stay on one basis. */
export function MoneyBasisToggle({ chart, testId }: { chart: string; testId?: string }) {
  const { t } = useTranslation()
  const mode = useStore(s => s.displayMode)
  const setMode = useStore(s => s.setDisplayMode)
  return <Segmented className="chart-basis" aria-label={t('ui.results.basisGroup', { chart })} data-testid={testId}>
    <Button size="sm" aria-pressed={mode === 'real'} onClick={() => setMode('real')}>{t('ui.results.basisReal')}</Button>
    <Button size="sm" aria-pressed={mode === 'nominal'} onClick={() => setMode('nominal')}>{t('ui.results.basisNominal')}</Button>
  </Segmented>
}
