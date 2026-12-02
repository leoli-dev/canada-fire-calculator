// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import '../../../i18n'
import { Switch } from '../../../ui'
import { ScheduleEditor, convertSchedule } from '../ScheduleEditor'
import { PostFireItemCard, type PostFireItem } from '../PostFireItemCard'
import { validatePostFireCashFlows } from '../../../engine/postFireCashFlows'
import { DEFAULT_INPUTS } from '../../../store'
import type { PostFireSchedule } from '../../../engine'

afterEach(cleanup)
it('native switch exposes checked state and toggles with Space', async () => {
  function Demo() { const [checked, set] = useState(false); return <Switch aria-label={'Inflation'} checked={checked} onChange={e => set(e.target.checked)} /> }
  render(<Demo />)
  const control = screen.getByRole('switch')
  expect(control.getAttribute('aria-checked')).toBe('false')
  control.focus(); await userEvent.keyboard(' ')
  expect(control.getAttribute('aria-checked')).toBe('true')
})
it('converts regular and irregular lists with an explicit new occurrence count', async () => {
  expect(convertSchedule({ mode: 'list', ages: [60, 64, 68] }, 'range', 55)).toEqual({ mode: 'range', fromAge: 60, toAge: 68, everyYears: 4 })
  expect(convertSchedule({ mode: 'list', ages: [60, 62, 67] }, 'range', 55)).toEqual({ mode: 'range', fromAge: 60, toAge: 67, everyYears: 1 })
  expect(convertSchedule({ mode: 'list', ages: [60, 64, 70] }, 'range', 55)).toEqual({ mode: 'range', fromAge: 60, toAge: 70, everyYears: 2 })
  expect(convertSchedule({ mode: 'range', fromAge: 60, toAge: 81, everyYears: 4 }, 'list', 55)).toEqual({ mode: 'list', ages: [60, 64, 68, 72, 76, 80] })
})
it('accepts Enter, comma, space and bulk paste, sorts and deduplicates, and deletes chips by keyboard', async () => {
  const change = vi.fn()
  function Demo() { const [schedule, set] = useState<PostFireSchedule>({ mode: 'list', ages: [] }); return <ScheduleEditor schedule={schedule} onChange={next => { change(next); set(next) }} minAge={55} maxAge={90} path="postFireIncomes.0.schedule" /> }
  render(<Demo />)
  const input = screen.getByRole('textbox', { name: 'Add ages' })
  const user = userEvent.setup()
  await user.type(input, '60{Enter}64,68 ')
  await user.click(input); await user.paste('70, 60, 72')
  expect(change).toHaveBeenLastCalledWith({ mode: 'list', ages: [60, 64, 68, 70, 72] })
  await user.keyboard('{Backspace}')
  expect(change).toHaveBeenLastCalledWith({ mode: 'list', ages: [60, 64, 68, 70] })
  await user.click(screen.getByRole('button', { name: 'Remove age 64' }))
  expect(change).toHaveBeenLastCalledWith({ mode: 'list', ages: [60, 68, 70] })
})
function CardDemo({ partnerOwner = false, density = 'professional' }: { partnerOwner?: boolean; density?: 'guided' | 'professional' }) {
  const [item, setItem] = useState<PostFireItem>({ id: 'old:contract', name: 'Contract', owner: partnerOwner ? 'partner' : 'self', annualAmount: 100, indexedToInflation: false, taxable: true, schedule: { mode: 'range', fromAge: DEFAULT_INPUTS.fireAge, toAge: DEFAULT_INPUTS.fireAge + 4, everyYears: 1 } })
  const [editing, setEditing] = useState(false)
  return <PostFireItemCard kind="income" item={item} index={0} editing={editing} density={density} issues={validatePostFireCashFlows({ ...DEFAULT_INPUTS, partner: null, postFireIncomes: [item as never] })} household={{ hasPartner: false, selfFireAge: DEFAULT_INPUTS.fireAge, selfMaxAge: DEFAULT_INPUTS.lifeExpectancy, partnerFireAge: null, partnerMaxAge: null, selfCurrentAge: DEFAULT_INPUTS.currentAge, partnerCurrentAge: null, baseYear: 2026 }} onEdit={() => setEditing(true)} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} onChange={setItem} onRemove={() => {}} />
}
for (const density of ['guided', 'professional'] as const) it(`${density} card focuses name, cancels to snapshot, disables invalid Done, and returns focus`, async () => {
  render(<CardDemo density={density} />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Contract' }))
  const name = screen.getByRole('textbox', { name: 'Name' })
  expect(document.activeElement).toBe(name)
  expect(screen.queryByRole('group', { name: 'Belongs to' })).toBeNull()
  await user.clear(name)
  expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Contract' }))
  await user.click(screen.getByRole('button', { name: 'Contract' }))
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Contract')
})
it('retains a correction control for removed partner ownership in a single household', async () => {
  render(<CardDemo partnerOwner />)
  await userEvent.click(screen.getByRole('button', { name: 'Contract' }))
  expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: /^You$/ }))
  expect(screen.queryByRole('group', { name: 'Belongs to' })).toBeNull()
  expect((screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(false)
})
