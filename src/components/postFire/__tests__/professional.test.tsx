// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '../../../i18n'
import { useStore, DEFAULT_INPUTS } from '../../../store'
import { ProfessionalInputs } from '../../ProfessionalInputs'
import { ProfessionalPostFire } from '../ProfessionalPostFire'
import { CanonicalEvidenceControl } from '../../CanonicalEvidenceControl'
import { validatePostFireCashFlows } from '../../../engine/postFireCashFlows'
import { track } from '../../../analytics'
import { setLanguage } from '../../../i18n'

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

const contract = (name = 'Contract', id = 'old:contract') => ({ id, name, owner: 'self' as const, annualAmount: 6000, indexedToInflation: false, taxable: true, schedule: { mode: 'range' as const, fromAge: 60, toAge: 80, everyYears: 4 } })
const seed = (items = [contract()]) => useStore.setState({ inputs: { ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, lifeExpectancy: 90, postFireIncomes: items } })
const amount = () => screen.getByRole('textbox', { name: 'Amount per year (nominal)' }) as HTMLInputElement
it('keeps invalid amount text after blur, preserves saved amounts and recovers on both arrow keys', async () => {
  seed(); render(<Demo />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Contract' }))
  await user.clear(amount()); await user.tab()
  expect(amount().value).toBe('')
  expect(useStore.getState().inputs.postFireIncomes![0].annualAmount).toBe(6000)
  expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true)
  await user.click(amount()); await user.keyboard('{ArrowUp}')
  expect(amount().value).toBe('6,001')
  expect(screen.queryByText('Enter a number before finishing.')).toBeNull()
  expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(false)
  await user.clear(amount()); await user.type(amount(), 'oops'); await user.tab()
  expect(amount().value).toBe('oops')
  await user.click(amount()); await user.keyboard('{ArrowDown}')
  expect(amount().value).toBe('6,000')
  expect(useStore.getState().inputs.postFireIncomes![0].annualAmount).toBe(6000)
  expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(false)
})
it('opens an earlier card without the later closing card stealing focus and returns each invoking control', async () => {
  seed([contract('First', 'first'), contract('Second', 'second')]); render(<Demo />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Second' }))
  await user.click(screen.getByRole('button', { name: 'First' }))
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }))
  await user.click(screen.getByRole('button', { name: 'Done' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }))
  await user.click(screen.getByRole('button', { name: 'Edit Second' }))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Second' }))
})
it('focuses a newly added income above an open expense and returns to its Add control', async () => {
  seed()
  useStore.setState({ inputs: { ...useStore.getState().inputs, postFireExpenses: [contract('Expense', 'expense')] } })
  render(<Demo />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Expense' }))
  const add = screen.getByRole('button', { name: 'Add income' })
  await user.click(add)
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }))
  expect((document.activeElement as HTMLInputElement).value).toBe('Extra income 2')
  await user.click(screen.getByRole('button', { name: 'Done' }))
  expect(document.activeElement).toBe(add)
})
it('invalidates Cancel snapshots on real Scenario A restore including identical-value restores', async () => {
  seed(); render(<Demo />)
  const user = userEvent.setup()
  act(() => useStore.getState().saveScenarioA())
  await user.click(screen.getByRole('button', { name: 'Contract' })); await user.clear(amount()); await user.type(amount(), '6500')
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await user.click(screen.getByRole('button', { name: 'Contract' })); await user.clear(amount()); await user.type(amount(), '7000')
  act(() => useStore.getState().restoreScenarioA())
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  expect(useStore.getState().inputs.postFireIncomes![0].annualAmount).toBe(6000)
  await user.click(screen.getByRole('button', { name: 'Contract' }))
  const epoch = useStore.getState().planEpoch
  await user.type(screen.getByRole('searchbox'), 'Contract')
  act(() => useStore.getState().restoreScenarioA())
  expect(useStore.getState().planEpoch).toBe(epoch + 1)
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Contract' }))
  await user.clear(amount()); await user.type(amount(), '8000')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(useStore.getState().inputs.postFireIncomes![0].annualAmount).toBe(6000)
  act(() => useStore.getState().reset())
  expect(screen.queryByRole('button', { name: 'Contract' })).toBeNull()
})
it('searches collapsed translated fields without opening multiple cards or destroying an invalid draft', async () => {
  seed([contract('First', 'first'), contract('Second', 'second')]); const view = render(<Demo />)
  const user = userEvent.setup()
  try {
    for (const [lang, label] of [['en', 'Grows with inflation'], ['fr', 'Indexé à l’inflation'], ['zh', '随通胀调整']]) {
      await act(() => setLanguage(lang))
      await user.clear(screen.getByRole('searchbox')); await user.type(screen.getByRole('searchbox'), label)
      expect(view.container.querySelectorAll('.post-fire-item.editing').length).toBe(1)
      expect(screen.getByRole('switch', { name: label })).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByRole('searchbox'))
    }
    await act(() => setLanguage('en')); await user.clear(screen.getByRole('searchbox'))
    await user.clear(amount())
    await user.type(screen.getByRole('searchbox'), 'Second')
    expect(view.container.querySelector('.post-fire-item.editing')?.getAttribute('data-item-id')).toBe('first')
    await user.clear(screen.getByRole('searchbox'))
    expect(amount().value).toBe('')
    expect(useStore.getState().inputs.postFireIncomes![0].annualAmount).toBe(6000)
  } finally { await act(() => setLanguage('en')) }
})
it('omits unresolved owner dates and counts and transfers focus after orphan correction', async () => {
  const item = { ...contract(), owner: 'partner' as const }
  useStore.setState({ inputs: { ...DEFAULT_INPUTS, currentAge: 41, fireAge: 55, postFireIncomes: [item] } })
  const view = render(<Demo />)
  const preview = view.container.querySelector('.post-fire-preview')!
  expect(preview.textContent).toContain('Choose an owner')
  expect(preview.textContent).not.toMatch(/\d/)
  expect(view.container.querySelector('.post-fire-summary')?.textContent).toContain('entered ages: 60, 64, 68, 72, 76, 80')
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Contract' }))
  screen.getByRole('button', { name: /^You$/ }).focus(); await user.keyboard(' ')
  expect(document.activeElement).toBe(amount())
  expect(view.container.querySelector('.post-fire-preview')?.textContent).toContain('6 times')
})
it('distinguishes entered ages from in-plan occurrences in an invalid collapsed card', () => {
  useStore.setState({ inputs: { ...DEFAULT_INPUTS, fireAge: 55, postFireIncomes: [{ ...contract(), schedule: { mode: 'list', ages: [52, 60, 70, 80] } }] } })
  const view = render(<Demo />)
  expect(view.container.querySelector('.post-fire-summary')?.textContent).toContain('entered ages: 52, 60, 70, 80')
  expect(view.container.querySelector('.post-fire-summary')?.textContent).not.toContain('4 times')
  expect(view.container.querySelector('.post-fire-preview')?.textContent).toContain('In the plan: 3 times')
})
it('trims completed names without changing typing or Cancel semantics', async () => {
  seed(); render(<Demo />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Contract' }))
  const name = screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement
  await user.clear(name); await user.type(name, '  Spaced contract  ')
  expect(name.value).toBe('  Spaced contract  ')
  await user.click(screen.getByRole('button', { name: 'Done' }))
  expect(useStore.getState().inputs.postFireIncomes![0].name).toBe('Spaced contract')
  await user.click(screen.getByRole('button', { name: 'Spaced contract' }))
  await user.clear(screen.getByRole('textbox', { name: 'Name' })); await user.type(screen.getByRole('textbox', { name: 'Name' }), '  Cancelled  ')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(useStore.getState().inputs.postFireIncomes![0].name).toBe('Spaced contract')
})
