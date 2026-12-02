import { Segmented, Button, Field, StatusChip, Callout, Disclosure } from '../ui'
import { fundingGapMessageKey } from '../fundingGapMessages'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  findEarliestFireAge,
  maxSustainableSpending,
  requiredFireAssets,
  runProjection,
  targetReport,
  type Inputs,
  type ProjectionResult,
} from '../engine'
import { useCad } from '../format'
import { useStore } from '../store'
import { track } from '../analytics'
import { Jargon } from './Jargon'
import { NumberInput } from './NumberInput'
import { hasUnverifiedLockedWithdrawals } from '../engine/capabilities'
import type { ReactNode } from 'react'

type Mode = 'last' | 'when' | 'number' | 'target'
const MODES: readonly Mode[] = ['last', 'when', 'number', 'target']

function ConclusionVerdict({ children, tone, testId, statusLabel }: { children: ReactNode; tone: 'ok' | 'bad' | 'uncertain'; testId?: string; statusLabel?: string }) {
  const { t } = useTranslation()
  return <div className="conclusion-heading"><StatusChip status={tone === 'uncertain' ? 'est' : tone}>{statusLabel ?? t(`ui.conclusion.${tone}`)}</StatusChip><p className={`verdict${tone === 'bad' ? ' verdict-bad' : ''}`} data-testid={testId}>{children}</p></div>
}

function ConclusionMetrics({ items }: { items: readonly (readonly [string, ReactNode])[] }) {
  const { t } = useTranslation()
  return <dl className="conclusion-metrics">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? t('ui.conclusion.notComputed')}</dd></div>)}</dl>
}

/**
 * The "will my money last" sentence, shared by the results summary and the
 * mobile peek above the form (FE-48), so the two can never disagree.
 */
export function headlineVerdict(t: TFunction, inputs: Inputs, result: ProjectionResult,
  flags: { estimate?: boolean; personTax?: boolean; taxWarning?: boolean }): { text: string; tone: 'ok' | 'bad' | 'uncertain' } {
  if (flags.estimate) return { text: result.success ? t('estimateSuccess', { age: inputs.lifeExpectancy }) : t('estimateDepleted', { age: result.depletedAge }), tone: result.success ? 'uncertain' : 'bad' }
  if (flags.personTax) return { text: result.success ? t('modeledSuccessUnverified', { age: inputs.lifeExpectancy }) : t('stratDepleted', { age: result.depletedAge }), tone: result.success ? 'uncertain' : 'bad' }
  if (!result.success) return { text: t('depleted', { age: result.depletedAge }), tone: 'bad' }
  const unverified = flags.taxWarning || hasUnverifiedLockedWithdrawals(inputs) || result.terminalTaxStatus === 'unsupported'
  return unverified ? { text: t('modeledSuccessUnverified', { age: inputs.lifeExpectancy }), tone: 'uncertain' } : { text: t('success', { age: inputs.lifeExpectancy }), tone: 'ok' }
}

export function ResultsPanel(props: { inputs: Inputs; result: ProjectionResult; annualAction?: ReactNode; legacyEstimate?: boolean; legacyOwnershipPending?: boolean; budgetBasisExcluded?: boolean; taxEstimate?: boolean; taxWarning?: boolean; personTax?: boolean }) {
  const { t } = useTranslation()
  const cad = useCad()
  const [mode, setMode] = useState<Mode>('last')
  const [sustainableRun, setSustainableRun] = useState<{ answer: ReturnType<typeof maxSustainableSpending>; inputs: Inputs; canonical: unknown } | null>(null)
  const { inputs, result } = props
  const canonical = useStore((s) => s.canonical)
  // The answer belongs to the plan it was computed for; any edit retires it.
  const sustainable = sustainableRun && sustainableRun.inputs === inputs && sustainableRun.canonical === canonical
    ? sustainableRun.answer : null

  const earliest = useMemo(
    () => (mode === 'when' ? findEarliestFireAge(inputs, canonical) : null),
    [mode, inputs, canonical],
  )
  const fireNumber = useMemo(
    () => (mode === 'number' ? requiredFireAssets(inputs, canonical) : null),
    [mode, inputs, canonical],
  )
  const projectedAtFire = useMemo(
    () =>
      mode === 'number' && fireNumber?.status === 'solved'
        ? targetReport(inputs, Number.MAX_SAFE_INTEGER).assetsAtFire
        : null,
    [mode, inputs, fireNumber],
  )
  const earliestAssets = useMemo(() => {
    if (mode !== 'when' || earliest?.status !== 'solved' || earliest.value === null) return null
    const row = runProjection({ ...inputs, fireAge: earliest.value }).rows.find(
      (x) => x.age === earliest.value,
    )
    return row ? row.balances.tfsa + row.balances.rrsp + row.balances.nonReg : null
  }, [mode, earliest, inputs])
  const set = useStore((s) => s.set)
  const markAnswers = useStore((s) => s.markAnswers)
  const setQuestionAnswer = useStore((s) => s.setQuestionAnswer)
  const entryMode = useStore((s) => s.entryMode)
  const dwzSpending = useMemo(
    () =>
      !props.legacyEstimate && mode === 'last' && (inputs.goal ?? 'legacy') === 'dieWithZero'
        ? maxSustainableSpending(inputs, canonical)
        : null,
    [mode, inputs, canonical],
  )
  const target = inputs.fireTargetAssets ?? 0
  const goal = useMemo(
    () => (mode === 'target' && target > 0 ? targetReport(inputs, target) : null),
    [mode, inputs, target],
  )
  const earlySale = (inputs.principalResidence?.sellAtAge ?? Infinity) < inputs.fireAge ||
    (inputs.investmentProperties ?? []).some((property) => (property.sellAtAge ?? Infinity) < inputs.fireAge)
  const quickEstimateUnsupported = inputs.principalResidence?.mode === 'planned' ||
    result.unfundedObligations.length > 0 || earlySale || fireNumber !== null && fireNumber.status !== 'solved'
  const quickEstimateMessage = inputs.principalResidence?.mode === 'planned'
    ? t('plannedPurchaseQuickUnsupported') : goal?.reason === 'investmentPropertySale'
      ? t('targetPropertySaleUnsupported') : fireNumber?.reason === 'nominalCapitalBasis'
        ? t('solverReason_nominalCapitalBasis') : fireNumber?.reason === 'investmentPropertySale'
          ? t('targetPropertySaleUnsupported') : result.unfundedObligations.length > 0
      ? t('fundingQuickUnsupported') : earlySale ? t('saleQuickUnsupported')
        : fireNumber?.reason === 'lockedWithdrawalLimits'
          ? t('solverReason_lockedWithdrawalLimits') : t(`solver_${fireNumber?.status ?? 'unsupported'}`)
  const lockedWithdrawalUnverified = hasUnverifiedLockedWithdrawals(inputs)
  const lastResultUnverified = result.success && (props.taxWarning || lockedWithdrawalUnverified || result.terminalTaxStatus === 'unsupported')
  // BE-42: a FIRE number priced from the projected FIRE-year basis is a labelled estimate.
  const fireNumberProjected = mode === 'number' && fireNumber?.status === 'solved' && fireNumber.assumptions.includes('projectedFireYearAllocation')
  const quickResultUnverified = (mode === 'when' && earliest?.reason === 'lockedWithdrawalLimits') ||
    (mode === 'number' && fireNumber?.reason === 'lockedWithdrawalLimits') || fireNumberProjected
  const targetResultUnverified = mode === 'target' && goal?.status === 'supported' && lockedWithdrawalUnverified
  const resultUnverified = props.taxWarning || props.taxEstimate || (mode === 'last' && lastResultUnverified) || quickResultUnverified || targetResultUnverified

  const ok =
    mode === 'last'
      ? result.success
      : mode === 'when'
        ? earliest?.status === 'solved'
      : mode === 'target'
          ? goal !== null && goal.status === 'supported' && goal.reachedAge !== null && goal.reachedAge <= inputs.fireAge
          : mode === 'number'
            ? !quickEstimateUnsupported && Number.isFinite(projectedAtFire) && fireNumber?.value !== null &&
              fireNumber?.value !== undefined && projectedAtFire! >= fireNumber.value
            : true

  // FE-37: a gate lowers the wording to an estimate; it never withholds
  // whether the money lasts or where the first shortfall is, so a failing plan
  // is never reduced to one large final net worth.
  const firstShortfall = result.rows.find((row) => row.shortfall > 0.5)
  const estimateVerdict = <>
    <ConclusionVerdict tone={result.success ? 'uncertain' : 'bad'} testId="estimate-verdict">
      {headlineVerdict(t, inputs, result, { estimate: true }).text}</ConclusionVerdict>
    {firstShortfall && <p data-testid="estimate-shortfall">{t('estimateShortfall', { age: firstShortfall.age, shortfall: cad(firstShortfall.shortfall) })}</p>}
  </>

  if (props.legacyEstimate) return (
    <div className={`summary uncertain${result.success ? '' : ' bad'}`} data-testid="legacy-estimate">
      {estimateVerdict}
      <p className="hint">{t(props.legacyOwnershipPending ? 'migrationLegacySummary'
        : props.budgetBasisExcluded ? 'budget.estimateExcluded' : 'migrationApproximate')}</p>
      <p>{t('finalNetWorth')}: <strong>{cad(result.finalNetWorth)}</strong></p>
      <ConclusionMetrics items={[[t('finalNetWorth'), cad(result.finalNetWorth)]]} />
      {props.annualAction}
    </div>
  )

  if (props.taxEstimate) return <div className={`summary uncertain${result.success ? '' : ' bad'}`} data-testid="person-tax-estimate">
    {estimateVerdict}
    <p className="hint">{t('be11TaxLimit')}</p>
    <p>{t('finalNetWorth')}: <strong>{cad(result.finalNetWorth)}</strong></p>
    <ConclusionMetrics items={[[t('finalNetWorth'), cad(result.finalNetWorth)]]} />
    {props.annualAction}
  </div>

  if (props.personTax) return <div className="summary uncertain" data-testid="person-tax-summary">
    <ConclusionVerdict tone={result.success ? 'uncertain' : 'bad'}>{headlineVerdict(t, inputs, result, { personTax: true }).text}</ConclusionVerdict>
    <p>{t('finalNetWorth')}: <strong>{cad(result.finalNetWorth)}</strong></p>
    <p className="hint">{t('be11.ledgerLimit')}</p>
    <ConclusionMetrics items={[[t('finalNetWorth'), cad(result.finalNetWorth)]]} />
    {props.annualAction}
  </div>

  return (
    <div className={`summary ${resultUnverified
      // FE-44: an unverified failure still reads as a failure.
      ? (ok || mode === 'target' && target <= 0 ? 'uncertain' : 'uncertain bad') : mode === 'target' && target <= 0 ? '' : ok ? 'ok' : 'bad'}`}>
      {/* FE-45: tabs with roving focus, arrow keys, and one labelled panel. */}
      <Segmented mode="tab" className="mode-tabs" role="tablist" aria-label={t('modeTabsLabel')}>
        {MODES.map((m, index) => (
          <Button
            key={m}
            id={`mode-tab-${m}`}
            type="button"
            role="tab"
            aria-selected={mode === m}
            aria-controls="mode-panel"
            tabIndex={mode === m ? 0 : -1}
            className={mode === m ? 'active' : ''}
            onClick={() => {
              setMode(m)
              track('question_mode_change', { mode: m })
            }}
            onKeyDown={(e) => {
              const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
              const next = e.key === 'Home' ? MODES[0] : e.key === 'End' ? MODES[MODES.length - 1]
                : step ? MODES[(index + step + MODES.length) % MODES.length] : null
              if (!next) return
              e.preventDefault()
              setMode(next)
              document.getElementById(`mode-tab-${next}`)?.focus()
            }}
          >
            {t(`mode_${m}`)}
          </Button>
        ))}
      </Segmented>

      <div role="tabpanel" id="mode-panel" aria-labelledby={`mode-tab-${mode}`}>
      {mode === 'last' && (
        <>
          <ConclusionVerdict tone={headlineVerdict(t, inputs, result, { taxWarning: props.taxWarning }).tone}>
            {headlineVerdict(t, inputs, result, { taxWarning: props.taxWarning }).text}
          </ConclusionVerdict>
          {lockedWithdrawalUnverified && <p className="hint">{t('lockedWithdrawalUnverified')}</p>}
          {result.success && lastResultUnverified && <Callout variant="warn" className="conclusion-checks"><ul className="needs-checks" data-testid="needs-checks">
            {props.taxWarning && <li>{t('checkPersonTax')}</li>}
            {lockedWithdrawalUnverified && <li>{t('checkLockedLimits')}</li>}
            {result.terminalTaxStatus === 'unsupported' && <li>{t('checkClosingTax')}</li>}
          </ul></Callout>}
          <ConclusionMetrics items={[
            [t('ui.conclusion.fundsUntil'), result.success ? inputs.lifeExpectancy : result.depletedAge],
            [t('finalNetWorth'), cad(result.finalNetWorth)],
            [t('estateValue'), result.terminalTaxStatus === 'estimated' ? cad(result.estateValue) : null],
          ]} />
          {/* FE-44: a failing plan gets a next step, not just a final net worth. */}
          {!result.success && <div className="next-steps" data-testid="next-steps">
            <p><strong>{t('nextStepsTitle')}</strong></p>
            <Button variant="secondary" size="sm" type="button" className="text-action" onClick={() => setMode('when')}>{t('nextStepEarliest')}</Button>
            <Button variant="secondary" size="sm" type="button" className="text-action" data-testid="next-step-sustainable" onClick={() => setSustainableRun({ answer: maxSustainableSpending(inputs, canonical), inputs, canonical })}>{t('nextStepSustainable')}</Button>
            {sustainable?.status === 'solved' && sustainable.value !== null && <p data-testid="next-step-sustainable-answer">{t('nextStepSustainableAnswer', { amount: cad(sustainable.value), age: inputs.lifeExpectancy })}</p>}
            {sustainable?.status === 'solved' && result.rows.some(row => row.postFireExpense > 0) && <p className="hint">{t('postFire.sustainableNote')}</p>}
            {sustainable && sustainable.status !== 'solved' && <p className="hint">{t(`solver_${sustainable.status}`)}</p>}
          </div>}
          {result.unfundedObligations.length > 0 && <ul className="funding-gaps">
            {result.unfundedObligations.map((gap) => <li key={gap.eventId + gap.reason}>
              {t(fundingGapMessageKey(gap.reason),
              { age: Number(gap.eventId.split(':')[1]), amount: Math.ceil(gap.amount) })}
            </li>)}
          </ul>}
          <Disclosure className="conclusion-estate"><summary>{t('ui.conclusion.estateExplanation')}</summary>
          <p>
            {t('finalNetWorth')}: <strong>{cad(result.finalNetWorth)}</strong>
            {result.terminalTaxStatus === 'estimated' && <>
              {' · '}
              {t('estateValue')}: <strong>{cad(result.estateValue)}</strong>
            </>}
          </p>
          {result.terminalTaxStatus === 'estimated' ? <p className="hint">{t('terminalTaxBreakdown', {
            registered: cad(result.terminalRegisteredIncome),
            gains: cad(result.terminalCapitalGainsIncome),
            tax: cad(result.estateTax),
            oas: cad(result.terminalOasRecovery),
            probate: cad(result.probateFee),
          })}</p> : <p className="hint">{t('terminalUnsupported')}</p>}
          <p className="hint">{t(inputs.partner ? 'terminalEstimateNote' : 'terminalEstimateNoteSingle')}</p>
          {result.terminalTaxDisclosure === 'quebecSimplified' && <p className="hint" data-testid="terminal-qc-simplified">{t('terminalQcSimplified')}</p>}
          </Disclosure>
          {dwzSpending?.status === 'solved' && dwzSpending.value !== null && (
            <>
              <p>
                {t('dwzSpending')}: <strong>{cad(dwzSpending.value)}</strong>
                <span className="hint"> ({t('currentSpending')}: {cad(inputs.retirementSpending)})</span>
              </p>
              <p className="hint"><Jargon text={t('dwzNote')} /></p>
              {result.rows.some(row => row.postFireExpense > 0) && <p className="hint">{t('postFire.sustainableNote')}</p>}
              <p className="dwz-warning"><Jargon text={t('dwzRiskWarning')} /></p>
            </>
          )}
          {dwzSpending && dwzSpending.status !== 'solved' &&
            <p className="hint">{dwzSpending.reason
              ? t(`solverReason_${dwzSpending.reason}`, { defaultValue: t(`solver_${dwzSpending.status}`) })
              : t(`solver_${dwzSpending.status}`)}</p>}
          {dwzSpending?.status === 'searchLimit' && dwzSpending.lastVerifiedBound !== null &&
            <p className="hint">{t('solverCheckedSpending', { amount: cad(dwzSpending.lastVerifiedBound), iterations: dwzSpending.iterations })}</p>}
        </>
      )}

      {mode === 'when' && (
        <>
          <ConclusionVerdict tone={earliest?.status === 'solved' ? (resultUnverified ? 'uncertain' : 'ok') : earliest?.status === 'infeasible' ? 'bad' : 'uncertain'}>
            {earliest?.status === 'solved'
              ? t('whenAnswer', { age: earliest.value })
              : earliest?.status === 'infeasible' ? t('whenNever', { age: earliest.lastVerifiedBound ?? inputs.currentAge })
                : earliest?.reason ? t(`solverReason_${earliest.reason}`, { defaultValue: t(`solver_${earliest.status}`) })
                  : t(`solver_${earliest?.status ?? 'unsupported'}`)}
          </ConclusionVerdict>
          <ConclusionMetrics items={[
            [t('ui.conclusion.earliestAge'), earliest?.status === 'solved' ? earliest.value : null],
            [t('ui.conclusion.assetsAtRetirement'), earliest?.status === 'solved' && earliestAssets !== null ? cad(earliestAssets) : null],
            [t('retirementSpending'), cad(inputs.retirementSpending)],
          ]} />
          {!!earliest?.postFireSkipped?.length && <Callout variant="warn">
            {t('postFire.solverSkipped', {
              count: earliest.postFireSkipped.reduce((sum, item) => sum + item.ages.length, 0),
              items: earliest.postFireSkipped.map(skipped => (skipped.kind === 'expense' ? inputs.postFireExpenses ?? [] : inputs.postFireIncomes ?? [])
                .find(item => item.id === skipped.id)?.name ?? skipped.id).join(', '),
            })}
          </Callout>}
          {earliest?.status !== 'solved' && earliest?.lastVerifiedBound !== null && earliest?.lastVerifiedBound !== undefined &&
            <p className="hint">{t('solverCheckedAge', { age: earliest.lastVerifiedBound, iterations: earliest.iterations })}</p>}
          {earliest?.status === 'solved' && earliestAssets !== null && (
            <p>
              <Jargon
                text={t('whenAssets', { age: earliest.value, amount: cad(earliestAssets) })}
              />
            </p>
          )}
          <p className="hint">
            <Jargon
              text={t('whenExplain', {
                life: inputs.lifeExpectancy,
                spending: cad(inputs.retirementSpending),
              })}
            />
          </p>
          <p className="hint">{t('solverWhenAssumptions')}</p>
        </>
      )}

      {mode === 'number' && (
        <>
          {quickEstimateUnsupported ? <>
            <ConclusionVerdict tone="uncertain">{quickEstimateMessage}</ConclusionVerdict>
            <ConclusionMetrics items={[[t('ui.conclusion.fireNumber'), null], [t('ui.conclusion.projectedAssets'), null], [t('ui.conclusion.difference'), null]]} />
            {fireNumber?.status === 'searchLimit' && fireNumber.lastVerifiedBound !== null &&
              <p className="hint">{t('solverCheckedAssets', { amount: cad(fireNumber.lastVerifiedBound), iterations: fireNumber.iterations })}</p>}
          </> : <>
          <ConclusionVerdict tone={!ok ? 'bad' : resultUnverified ? 'uncertain' : 'ok'}>
            {t('numberAnswer', { age: inputs.fireAge, amount: cad(fireNumber!.value!) })}
          </ConclusionVerdict>
          <ConclusionMetrics items={[
            [t('ui.conclusion.fireNumber'), fireNumber?.value != null ? cad(fireNumber.value) : null],
            [t('ui.conclusion.projectedAssets'), Number.isFinite(projectedAtFire) ? cad(projectedAtFire!) : null],
            [t('ui.conclusion.difference'), Number.isFinite(projectedAtFire) && fireNumber?.value != null ? cad(projectedAtFire! >= fireNumber.value ? projectedAtFire! - fireNumber.value : fireNumber.value - projectedAtFire!) : null],
          ]} />
          {Number.isFinite(projectedAtFire) && fireNumber?.value !== null && fireNumber?.value !== undefined && (
            <p>
              <Jargon
                text={
                  t('numberHave', { age: inputs.fireAge, amount: cad(projectedAtFire!) }) +
                  (projectedAtFire! >= fireNumber.value
                    ? t('numberSurplus', { amount: cad(projectedAtFire! - fireNumber.value) })
                    : t('numberGap', { amount: cad(fireNumber.value - projectedAtFire!) }))
                }
              />
            </p>
          )}
          <p className="hint">
            <Jargon text={t('numberExplain', { age: inputs.fireAge, life: inputs.lifeExpectancy })} />
          </p>
          {fireNumberProjected && <p className="hint" data-testid="fire-number-projected">{t('fireNumberProjectedBasis', { age: inputs.fireAge })}</p>}
          </>}
          <p className="hint">{t('solverNumberAssumptions')}</p>
        </>
      )}

      {mode === 'target' && (
        <>
          <Field className="field target-field">
            <span><Jargon text={t('targetInputLabel')} /></span>
            <NumberInput
              step={50000}
              value={inputs.fireTargetAssets ?? null}
              onChange={(v) => {
                set({ fireTargetAssets: v })
                setQuestionAnswer('time.work.target', v != null && v > 0 ? 'yes' : 'no')
                markAnswers(['fireTargetAssets'], v != null && v > 0 ? 'confirmed' : 'notApplicable')
                if (entryMode === 'guided') useStore.getState().generateGuidedResults()
              }}
            />
          </Field>
          {!goal && <><StatusChip status="est">{t('ui.conclusion.uncertain')}</StatusChip><p className="hint">{t('targetUnset')}</p></>}
          {goal?.status === 'unsupported' && <ConclusionVerdict tone="uncertain">{quickEstimateMessage}</ConclusionVerdict>}
          {goal?.status === 'supported' && (
            <ConclusionVerdict tone={!ok ? 'bad' : resultUnverified ? 'uncertain' : 'ok'}
              statusLabel={!resultUnverified && ok ? t('ui.conclusion.targetReached') : undefined}>
              {goal.reachedAge !== null && goal.reachedAge < inputs.fireAge
                ? t('targetReachedEarly', {
                    fireAge: inputs.fireAge,
                    amount: cad(goal.assetsAtFire),
                    age: goal.reachedAge,
                    target: cad(target),
                  })
                : goal.reachedAge !== null && goal.reachedAge === inputs.fireAge
                  ? t('targetReachedAtFire', {
                      fireAge: inputs.fireAge,
                      amount: cad(goal.assetsAtFire),
                      target: cad(target),
                    })
                  : goal.reachedAge !== null
                  ? t('targetLate', {
                      fireAge: inputs.fireAge,
                      amount: cad(goal.assetsAtFire),
                      target: cad(target),
                      age: goal.reachedAge,
                    })
                  : t('targetNever', { target: cad(target) })}
            </ConclusionVerdict>
          )}
          <ConclusionMetrics items={[
            [t('ui.conclusion.target'), goal?.status === 'supported' ? cad(target) : null],
            [t('ui.conclusion.projectedAssets'), goal?.status === 'supported' && goal.reachedAge !== null ? cad(goal.assetsAtFire) : null],
            [t('ui.conclusion.targetAge'), goal?.status === 'supported' ? goal.reachedAge : null],
          ]} />
          {targetResultUnverified && <p className="hint">{t('lockedWithdrawalUnverified')}</p>}
          <p className="hint"><Jargon text={t('targetHint')} /></p>
        </>
      )}
      </div>
      {props.annualAction}
    </div>
  )
}
