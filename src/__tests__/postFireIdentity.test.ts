// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { allocatePostFireId } from '../engine/postFireCashFlows'
import { DEFAULT_INPUTS } from '../store'

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); vi.resetModules() })
function stuckRandom() {
  return vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
    if (array instanceof Uint8Array) array.fill(10)
    return array
  })
}
it('keeps the eight-character format and makes bounded progress when every random draw collides', () => {
  const random = stuckRandom()
  const reserved = ['pfi_aaaaaaaa', 'pfi_aaaaaaab', 'old:contract']
  expect(allocatePostFireId('pfi', DEFAULT_INPUTS, reserved)).toBe('pfi_aaaaaaac')
  expect(allocatePostFireId('pfe', DEFAULT_INPUTS, reserved)).toMatch(/^pfe_[0-9a-z]{8}$/)
  expect(random).toHaveBeenCalledTimes(2)
})
it('reserves removed legacy IDs and allocations across reload, Scenario A restore, and reset', async () => {
  stuckRandom()
  vi.resetModules()
  const { useStore } = await import('../store')
  const item = { id: 'pfi_aaaaaaaa', name: 'Legacy contract', owner: 'self' as const, annualAmount: 6000,
    indexedToInflation: false, taxable: true, schedule: { mode: 'list' as const, ages: [60] } }
  useStore.getState().set({ postFireIncomes: [item] })
  useStore.getState().saveScenarioA()
  useStore.getState().set({ postFireIncomes: [] })
  const first = useStore.getState().addPostFireItem('income', 'First')!
  expect(first).toBe('pfi_aaaaaaab')
  useStore.getState().restoreScenarioA()
  expect(useStore.getState().inputs.postFireIncomes![0].id).toBe(item.id)
  useStore.getState().set({ postFireIncomes: [] })
  vi.resetModules()
  const reloaded = await import('../store')
  expect(reloaded.getStorageReadOnlyReason()).toBeNull()
  const second = reloaded.useStore.getState().addPostFireItem('income', 'Second')!
  expect(second).toBe('pfi_aaaaaaac')
  reloaded.useStore.getState().reset()
  const third = reloaded.useStore.getState().addPostFireItem('income', 'Third')!
  expect(third).toBe('pfi_aaaaaaad')
  for (const id of [first, second, third]) expect(id).toMatch(/^pfi_[0-9a-z]{8}$/)
  expect(new Set([item.id, first, second, third]).size).toBe(4)
  expect(JSON.parse(localStorage.getItem('fire-inputs')!).state.postFireReservedIds).toEqual(expect.arrayContaining([item.id, first, second, third]))
})
it('rehydration invalidates editors independently of item identity and ordinary field changes', async () => {
  vi.resetModules()
  const { useStore } = await import('../store')
  const epoch = useStore.getState().planEpoch
  useStore.getState().set({ annualSavings: 12345 })
  expect(useStore.getState().planEpoch).toBe(epoch)
  await useStore.persist.rehydrate()
  expect(useStore.getState().planEpoch).toBe(epoch + 1)
})
