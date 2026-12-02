// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '../../../i18n'
import { useStore, DEFAULT_INPUTS } from '../../../store'
import { ProfessionalInputs } from '../../ProfessionalInputs'
import { ProfessionalPostFire } from '../ProfessionalPostFire'
import { CanonicalEvidenceControl } from '../../CanonicalEvidenceControl'
import { validatePostFireCashFlows } from '../../../engine/postFireCashFlows'
import { track } from '../../../analytics'

vi.mock('../../../analytics', async importOriginal => ({ ...await importOriginal<typeof import('../../../analytics')>(), track: vi.fn() }))
const initial = useStore.getState()
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  useStore.setState({ inputs: structuredClone(DEFAULT_INPUTS), answerMeta: {}, canonical: null })
})
afterEach(() => { cleanup(); useStore.setState(initial); vi.unstubAllGlobals(); vi.clearAllMocks() })
function Demo() { const inputs = useStore(state => state.inputs); return <ProfessionalInputs><ProfessionalPostFire issues={validatePostFireCashFlows(inputs)} /></ProfessionalInputs> }
it('uses kind-scoped identity even for equal legacy IDs and emits only kind and mode analytics', async () => {
  const base = { id: 'old:contract', name: 'Income contract', owner: 'self' as const, annualAmount: 0, schedule: { mode: 'range' as const, fromAge: DEFAULT_INPUTS.fireAge, toAge: DEFAULT_INPUTS.fireAge + 5, everyYears: 1 } }
  useStore.setState({ inputs: { ...DEFAULT_INPUTS, postFireIncomes: [{ ...base, indexedToInflation: false, taxable: true }], postFireExpenses: [{ ...base, name: 'Expense contract' }] } })
  const view = render(<Demo />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Income contract' }))
  await user.click(screen.getByRole('button', { name: 'List ages' }))
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await user.click(screen.getByRole('button', { name: 'Expense contract' }))
  expect(view.container.querySelectorAll('.post-fire-item.editing').length).toBe(1)
  expect(view.container.querySelector('.post-fire-item.editing')?.getAttribute('data-post-fire-kind')).toBe('expense')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  await user.click(screen.getByRole('button', { name: 'Add income' }))
  await user.click(screen.getByRole('button', { name: 'Remove Extra income 2' }))
  expect(vi.mocked(track).mock.calls).toEqual([
    ['post_fire_schedule_mode', { kind: 'income', mode: 'list' }],
    ['post_fire_item_add', { kind: 'income' }],
    ['post_fire_item_remove', { kind: 'income' }],
  ])
})
it('disables adding the twenty-first item and keeps empty types independent', () => {
  useStore.setState({ inputs: { ...DEFAULT_INPUTS, postFireExpenses: Array.from({ length: 20 }, (_, index) => ({ id: `pfe_${index}`, name: `Expense ${index}`, owner: 'self', annualAmount: 0, schedule: { mode: 'list', ages: [DEFAULT_INPUTS.fireAge] } })) } })
  render(<Demo />)
  expect((screen.getByRole('button', { name: 'Add expense' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Add income' }) as HTMLButtonElement).disabled).toBe(false)
  expect(screen.getByText('Up to 20 items per type.')).toBeTruthy()
})
it('shows the shared canonical warning before election only for plans with items', () => {
  const view = render(<CanonicalEvidenceControl embedded />)
  expect(screen.queryByTestId('post-fire-canonical-notice')).toBeNull()
  useStore.setState({ inputs: { ...DEFAULT_INPUTS, postFireExpenses: [{ id: 'contract', name: 'Contract', owner: 'self', annualAmount: 0, schedule: { mode: 'list', ages: [DEFAULT_INPUTS.fireAge] } }] } })
  view.rerender(<CanonicalEvidenceControl embedded />)
  expect(within(screen.getByTestId('canonical-evidence')).getByTestId('post-fire-canonical-notice').textContent).toContain('If you turn it on')
  expect(useStore.getState().canonical?.deterministicProjection).toBeUndefined()
})
