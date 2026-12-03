import { Button, Field, Segmented, Sheet, StatusChip } from '../ui'
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useCad, useCadDetail } from '../format'
import { annualSheetCellStatus, annualSheetDisplayValue, annualSheetText, type AnnualSheetCell, type AnnualSheetModel, type AnnualSheetRow, type AnnualSheetUnit } from '../annualSheet'
import { annualSheetCopy } from './annualSheetCopy'
import { MoneyBasisToggle } from './MoneyBasis'
import './AnnualSheetDialog.css'

const rendered = (node: HTMLElement | null | undefined): node is HTMLElement => !!node?.isConnected && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'

export interface AnnualSheetDialogProps {
  open: boolean
  model: AnnualSheetModel
  moneyMode?: 'real' | 'nominal'
  destination?: { year: number; rowId: string }
  onClose: () => void
}

/** Callers own the current scenario and revision, and may seed the initial money mode. */
export function AnnualSheetDialog(props: AnnualSheetDialogProps) {
  // Revision keys also discard expanded rows and selected explanations on updated results.
  return props.open ? <AnnualSheetSession key={`${props.model.scenarioId}:${props.model.revision}`} {...props} /> : null
}

function AnnualSheetSession({ model, moneyMode = 'real', onClose, destination }: AnnualSheetDialogProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage || i18n.language
  const copy = annualSheetCopy[language.startsWith('fr') ? 'fr' : language.startsWith('zh') ? 'zh' : 'en']
  const text = (value: Parameters<typeof annualSheetText>[0]) => annualSheetText(value, language)
  const hasEstimates = (rows: AnnualSheetRow[]): boolean => rows.some(row =>
    Object.values(row.cells ?? {}).some(cell => cell.status === 'estimated') || (row.children && hasEstimates(row.children)))
  const cad = useCad()
  const detailCad = useCadDetail()
  const fullCad = useCad(2)
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLElement>(null)
  const detailTrigger = useRef<HTMLElement | null>(null)
  const detailViewport = useRef('')
  const viewport = () => `${window.innerWidth}:${window.innerHeight}`
  const initialDestinationPending = useRef(false)
  // Imported item IDs are opaque ledger keys. Keep existing row DOM identifiers
  // while giving items a separate, whitespace-free namespace.
  const rowTokens = new Map<string, number>()
  const indexRows = (rows: AnnualSheetRow[]) => rows.forEach(row => {
    rowTokens.set(row.id, rowTokens.size)
    if (row.children) indexRows(row.children)
  })
  indexRows(model.rows)
  const isItem = (row: AnnualSheetRow) => /^postFire(Income|Expense)\./.test(row.id)
  const rowToken = (row: AnnualSheetRow) => isItem(row) ? `${id}-item-row-${rowTokens.get(row.id)}` : `${id}-row-${row.id}`
  const valueToken = (row: AnnualSheetRow) => isItem(row) ? `${id}-item-value-${rowTokens.get(row.id)}` : `${id}-year-value-${row.id}`
  const yearHeaders = useRef(new Map<number, HTMLTableCellElement>())
  const rowHeaders = useRef(new Map<string, HTMLTableCellElement>())
  const yearList = useRef<HTMLDivElement>(null)
  const yearRows = useRef(new Map<string, HTMLElement>())
  const tableWasHidden = useRef(false)
  const pendingJump = useRef<{ year: number; rowId?: string } | null>(null)
  const [phone, setPhone] = useState(() => window.matchMedia("(max-width: 640px)").matches)
  const tablePhone = useRef(phone)
  const [view, setView] = useState<"year" | "table">("year")
  const [activeMoneyMode, setActiveMoneyMode] = useState<'real' | 'nominal'>(moneyMode)
  useEffect(() => {
    setActiveMoneyMode(moneyMode)
  }, [moneyMode])
  useEffect(() => {
    const media = window.matchMedia("(max-width: 640px)")
    const update = () => setPhone(media.matches)
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [])
  const [year, setYear] = useState(model.years[0]?.year ?? model.baseYear)
  const [selection, setSelection] = useState<{ row: AnnualSheetRow; year: number } | null>(null)
  const detailPhone = useRef(phone)
  useEffect(() => {
    const changed = detailPhone.current !== phone
    detailPhone.current = phone
    if (!changed || !selection) return
    // Moving between the nested Sheet and desktop inspector unmounts the
    // focused panel. Re-establish focus after the old trap releases it.
    const frame = requestAnimationFrame(() => {
      detail.current?.querySelector<HTMLButtonElement>('button')?.focus()
      // The released phone Sheet can focus a sticky Table Inspect button and
      // scroll the year away after the layout reveal. Repeat that same jump
      // once its focus trap has gone, while the desktop detail stays open.
      if (!phone) jump(selection.year, selection.row.id)
    })
    return () => cancelAnimationFrame(frame)
  }, [phone, selection])
  const [jumpReason, setJumpReason] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    const result = new Set<string>()
    const visit = (rows: AnnualSheetRow[]) => rows.forEach(row => {
      if (row.initiallyExpanded === false) result.add(row.id)
      if (row.children) visit(row.children)
    })
    visit(model.rows)
    return result
  })

  useLayoutEffect(() => {
    // Tab and responsive layout can both reveal a hidden Table. Explicit jumps
    // align themselves; inspecting another visible year must preserve scroll.
    const hidden = phone && view !== 'table'
    const revealing = tableWasHidden.current && !hidden
    tableWasHidden.current = hidden
    const becomingDesktop = tablePhone.current && !phone
    tablePhone.current = phone
    if (becomingDesktop && selection) {
      // The desktop inspector needs its selected row and year beside it, even
      // when the phone Table was already visible beneath the nested Sheet.
      jump(selection.year, selection.row.id)
      return
    }
    if (!revealing) return
    const port = scroller.current
    const header = yearHeaders.current.get(year)
    if (port && header) port.scrollLeft = Math.max(0, header.offsetLeft - (rowHeaders.current.values().next().value?.offsetWidth ?? 144))
  }, [phone, view, year, selection])

  useEffect(() => {
    const node = dialog.current!
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    const scrollX = window.scrollX
    const scrollY = window.scrollY
    const openingViewport = viewport()
    const timelineRow = trigger?.dataset.annualRow
    document.body.style.overflow = 'hidden'
    node.showModal()
    // React autoFocus runs while the dialog is still closed. Once modal,
    // Chromium can instead choose a scrollable header as its first target
    // on narrow screens; explicitly focus the persistent close control.
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      node.close()
      document.body.style.overflow = overflow
      // Timeline rows can be replaced or hidden when the Results layout changes.
      const opener = timelineRow ? Array.from(document.querySelectorAll<HTMLElement>('[data-annual-row]')).find(element => element.dataset.annualRow === timelineRow) : trigger
      const target = rendered(opener) ? opener : document.getElementById('phone-results-tab')
      if (rendered(target)) {
        if (viewport() !== openingViewport || target !== opener) {
          // Center a live timeline opener after rotation so the Results sticky
          // navigation cannot cover its restored focus cue.
          target.scrollIntoView({ block: timelineRow && target === opener ? 'center' : 'nearest', inline: 'nearest' })
        }
        target.focus({ preventScroll: true })
      }
      if (viewport() === openingViewport && target === opener) window.scrollTo(scrollX, scrollY)
    }
  }, [])

  const format = (value: number, unit: AnnualSheetUnit, full = false) => {
    if (unit === 'CAD') return (full ? fullCad : cad)(value)
    return new Intl.NumberFormat(language, unit === 'percent' ? { style: 'percent', maximumFractionDigits: full ? 4 : 1 } : { maximumFractionDigits: full ? 8 : 2 }).format(value)
  }
  const cellValue = (cell: AnnualSheetCell | undefined, selectedYear: number, full = false, preserveCents = false) => {
    if (!cell) return copy['not-computed']
    const column = model.years.find(column => column.year === selectedYear)
    const value = column ? annualSheetDisplayValue(cell, column, activeMoneyMode) : null
    return value === null ? copy[annualSheetCellStatus(cell, column, activeMoneyMode)] : `${cell.status === 'estimated' ? '≈ ' : ''}${preserveCents && cell.unit === 'CAD' ? detailCad(value) : format(value, cell.unit, full)}`
  }
  const jump = (target: number, rowId?: string) => {
    pendingJump.current = { year: target, rowId }
    setYear(target)
    const port = scroller.current
    const header = yearHeaders.current.get(target)
    if (port && header) port.scrollLeft = Math.max(0, header.offsetLeft - (rowHeaders.current.values().next().value?.offsetWidth ?? 144))
    if (port && rowId) {
      // Reveal the target's ancestors before scrolling on the next paint.
      const path = (rows: AnnualSheetRow[], parents: string[]): string[] | undefined => {
        for (const row of rows) {
          if (row.id === rowId) return parents
          const found = row.children && path(row.children, [...parents, row.id])
          if (found) return found
        }
      }
      const parents = path(model.rows, []) ?? []
      setCollapsed(current => new Set([...current].filter(key => !parents.includes(key))))
    }
  }
  useLayoutEffect(() => {
    const target = pendingJump.current
    if (!target) return
    pendingJump.current = null
    const port = scroller.current
    const header = yearHeaders.current.get(target.year)
    if (port && header) port.scrollLeft = Math.max(0, header.offsetLeft - (rowHeaders.current.values().next().value?.offsetWidth ?? 144))
    if (!target.rowId) return
    const row = rowHeaders.current.get(target.rowId)
    if (port && row) port.scrollTop = Math.max(0, row.offsetTop - (port.querySelector('thead')?.clientHeight ?? 44))
    const yearRow = yearRows.current.get(target.rowId)
    if (yearRow && yearList.current) yearList.current.scrollTop = yearRow.offsetTop
  }, [year, collapsed, phone, view])
  useEffect(() => {
    if (!destination) return
    initialDestinationPending.current = true
    jump(destination.year, destination.rowId)
    const find = (rows: AnnualSheetRow[]): AnnualSheetRow | undefined => {
      for (const row of rows) {
        if (row.id === destination.rowId) return row
        const child = row.children && find(row.children)
        if (child) return child
      }
    }
    const row = find(model.rows)
    if (row) setSelection({ row, year: destination.year })
  }, [destination])
  useEffect(() => {
    if (!initialDestinationPending.current || !selection) return
    // Initial destination selection mounts the detail panel and, on phones,
    // its nested Sheet. Wait for that commit before focusing its contents.
    const frame = requestAnimationFrame(() => {
      initialDestinationPending.current = false
      detailViewport.current = viewport()
      detailTrigger.current = phone ? yearRows.current.get(selection.row.id) ?? null
        : rowHeaders.current.get(selection.row.id)?.querySelector('.annual-sheet-inspect') ?? null
      detail.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [destination, selection, phone])
  const inspect = (row: AnnualSheetRow, selectedYear: number, trigger: HTMLElement) => {
    detailViewport.current = viewport()
    // Pointer cells are deliberately outside the Tab order. Return to the
    // equivalent native row button, which remains focusable inside the modal.
    detailTrigger.current = trigger instanceof HTMLButtonElement
      ? trigger
      : rowHeaders.current.get(row.id)?.querySelector<HTMLButtonElement>('.annual-sheet-inspect') ?? null
    setYear(selectedYear)
    setSelection({ row, year: selectedYear })
    requestAnimationFrame(() => detail.current?.focus())
  }
  const renderRows = (rows: AnnualSheetRow[], depth = 0): React.ReactNode => rows.map(row => {
    const hasChildren = !!row.children?.length
    const expanded = !collapsed.has(row.id)
    return <tbody key={row.id}>
      <tr className={hasChildren || row.kind === 'group' ? 'annual-sheet-group' : undefined}>
        <th scope="row" aria-label={text(row.label)} id={rowToken(row)} ref={node => { if (node) rowHeaders.current.set(row.id, node); else rowHeaders.current.delete(row.id) }}>
          <div style={{ paddingInlineStart: depth * 10 }}>
            {hasChildren && <Button type="button" aria-expanded={expanded} aria-label={text(row.label)} onClick={() => setCollapsed(current => {
              const next = new Set(current); if (next.has(row.id)) next.delete(row.id); else next.add(row.id); return next
            })}>{expanded ? '−' : '+'}</Button>}
            <span>{text(row.label)}</span>
            {(row.kind !== 'group' || row.cells) && <Button type="button" className="annual-sheet-inspect" aria-label={`${copy.inspect}: ${text(row.label)}, ${year}`} onClick={event => inspect(row, year, event.currentTarget)}><span aria-hidden="true">ⓘ</span></Button>}
          </div>
        </th>
        {model.years.map(column => <td className={selection?.row.id === row.id && selection.year === column.year ? "annual-sheet-selected" : undefined} key={column.year} headers={`${rowToken(row)} ${id}-year-${column.year}`} onClick={row.kind === 'group' && !row.cells ? undefined : event => inspect(row, column.year, event.currentTarget)}>
          {row.kind === 'group' && !row.cells ? '' : <><span>{cellValue(row.cells?.[column.year], column.year, false, /^postFire(Income|Expense)\./.test(row.id))}</span><span className="annual-sheet-status">{copy[annualSheetCellStatus(row.cells?.[column.year], column, activeMoneyMode)]}</span></>}
        </td>)}
      </tr>
    </tbody>
  }).flatMap((body, index) => {
    const row = rows[index]
    return <Fragment key={row.id}>{body}{row.children && !collapsed.has(row.id) ? renderRows(row.children, depth + 1) : null}</Fragment>
  })
  const selectedCell = selection?.row.cells?.[selection.year]
  const selectedColumn = model.years.find(column => column.year === selection?.year)
  const selectedStatus = annualSheetCellStatus(selectedCell, selectedColumn, activeMoneyMode)
  const selectedAvailable = selectedStatus === 'calculated' || selectedStatus === 'estimated'
  // A failed display conversion does not invalidate the normalized source ledger.
  // Unavailable source statuses still suppress any stale numeric payload.
  const selectedSourceAvailable = !!selectedCell
    && (selectedCell.status === 'calculated' || selectedCell.status === 'estimated')
    && selectedCell.value !== null && Number.isFinite(selectedCell.value)
  const explanations = selection && selectedCell?.explanationRefs?.map(reference => ({ reference, explanation: model.resolveExplanation?.(reference) }))

  const hideDetails = () => {
    const selected = selection
    const changedViewport = detailViewport.current !== viewport()
    setSelection(null)
    // Let the nested Sheet release its focus trap before restoring the row.
    // Pointer inspection need not have focused that row before the Sheet opened.
    requestAnimationFrame(() => {
      const yearView = phone && view === 'year'
      const row = selected && (yearView ? yearRows.current.get(selected.row.id) : rowHeaders.current.get(selected.row.id))
      const target = yearView ? row : row?.querySelector<HTMLElement>('.annual-sheet-inspect')
      if (rendered(target)) {
        // Resolve identity in the active representation, then reveal inside its
        // real scrollport. Preserve fixed-width pointer and keyboard scroll.
        if (changedViewport || target !== detailTrigger.current) {
          const port = yearView ? yearList.current : scroller.current
          if (port && row) {
            const top = row.getBoundingClientRect().top - port.getBoundingClientRect().top
            const inset = yearView ? 0 : port.querySelector('thead')?.clientHeight ?? 44
            if (top < inset || top + row.clientHeight > port.clientHeight) port.scrollTop += top - inset
          }
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        target.focus({ preventScroll: true })
      } else closeButton.current?.focus({ preventScroll: true })
    })
  }
  const ageRow = model.rows.find(row => row.cells?.[year]?.unit === 'years')
  const yearIndex = model.years.findIndex(column => column.year === year)
  const renderYearRows = (rows: AnnualSheetRow[], depth = 0): React.ReactNode => rows.map(row => {
    const expanded = !collapsed.has(row.id)
    const hasChildren = !!row.children?.length
    return <Fragment key={row.id}>
      {hasChildren || row.kind === "group" ? <div className="annual-year-group">
        {hasChildren ? <Button aria-expanded={expanded} onClick={() => setCollapsed(current => { const next = new Set(current); if (next.has(row.id)) next.delete(row.id); else next.add(row.id); return next })}>{expanded ? "−" : "+"} {text(row.label)}</Button> : <strong>{text(row.label)}</strong>}
      </div> : null}
      {(row.kind !== "group" || row.cells) && <Button ref={node => { if (node) yearRows.current.set(row.id, node); else yearRows.current.delete(row.id) }} className="annual-year-row" style={{ paddingInlineStart: 12 + depth * 10 }} aria-label={`${copy.inspect}: ${text(row.label)}, ${year}`} aria-describedby={valueToken(row)} onClick={event => inspect(row, year, event.currentTarget)}>
        <span>{text(row.label)}</span><span id={valueToken(row)} className="annual-year-value">{['calculated', 'estimated'].includes(annualSheetCellStatus(row.cells?.[year], model.years[yearIndex], activeMoneyMode)) && cellValue(row.cells?.[year], year, false, /^postFire(Income|Expense)\./.test(row.id))}<span className="annual-year-status">{copy[annualSheetCellStatus(row.cells?.[year], model.years[yearIndex], activeMoneyMode)]}</span></span>
      </Button>}
      {hasChildren && expanded && renderYearRows(row.children!, depth + 1)}
    </Fragment>
  })
  const details = selection ? <aside ref={detail} tabIndex={-1} className="annual-sheet-detail" aria-label={copy.details}>
        <Button type="button" onClick={hideDetails}>{copy.hide}</Button>
        <h3><span>{text(selection.row.label)} · {selection.year}: </span><span className="annual-detail-value">{cellValue(selectedCell, selection.year, true)}</span></h3>
        <dl>
          <dt>{copy.status}</dt><dd>{copy[selectedStatus]}</dd>
          {selectedSourceAvailable && selectedCell?.unit === 'CAD' && selectedCell.value !== null && <><dt>{copy.normalized}</dt><dd>{fullCad(selectedCell.value)}</dd></>}
          {selectedCell && <><dt>{copy.timing}</dt><dd>{copy[selectedCell.timing]}</dd><dt>{copy.native}</dt><dd>{selectedCell.nativeBasis ? text(selectedCell.nativeBasis) : selectedCell.unit === "CAD" ? copy.normalized : copy.unitValue}</dd><dt>{copy.conversion}</dt><dd>{selectedAvailable && selectedCell.conversion && <>{text(selectedCell.conversion)} · </>}{!selectedAvailable ? copy[selectedStatus] : selectedCell.basis === 'nominal-tax-basis' ? copy.taxBasis : selectedCell.unit === 'CAD' && activeMoneyMode === 'real' ? selectedCell.realValue !== undefined ? /^postFire(Income|Expense)\./.test(selection.row.id) ? copy.recordedReal : copy.realBridge : `${copy.factor}: ${selectedCell.realFactor ?? (selectedCell.timing === 'opening' ? selectedColumn?.openingRealFactor ?? selectedColumn?.realFactor : selectedColumn?.realFactor)} (${copy.base}: ${model.baseYear})` : copy.unchanged}</dd>{selectedCell.reason && <><dt>{copy.reason}</dt><dd>{text(selectedCell.reason)}</dd></>}</>}
        </dl>
        {explanations?.map(({ reference, explanation }) => <section key={reference}>
          {!explanation ? <p>{copy.missingExplanation}</p> : <>
            {explanation.summary && <p>{text(explanation.summary)}</p>}
            {explanation.sources && <p>{copy.sources}: {explanation.sources.map(source => `${text(source.label)} (${copy[source.granularity]}${source.displayReference ? `: ${text(source.displayReference)}` : ''})`).join('; ')}</p>}
            {explanation.formulaBasis && <p>{text(explanation.formulaBasis)}</p>}
            {selectedSourceAvailable && explanation.formula && <p>{copy.formula}: {explanation.formula.map(part => `${part.direction === 'add' ? '+' : '−'} ${text(part.label)} ${Number.isFinite(part.value) ? format(part.value, part.unit, true) : copy.unknown}${part.unit === "CAD" ? ` (${part.basis === "nominal-tax-basis" ? copy.taxBasis : copy.normalized})` : ""}`).join('; ')}</p>}
            {explanation.rulePackage && <p>{copy.rule}: {explanation.rulePackage}</p>}{explanation.taxYear && <p>{copy.taxYear}: {explanation.taxYear}</p>}{explanation.projectionYear && <p>{copy.projectionYear}: {explanation.projectionYear}</p>}
            {explanation.forwardAssumption && <p>{copy.assumption}: {text(explanation.forwardAssumption)}</p>}
            {explanation.limitations?.map((limit, index) => <p key={index}>{copy.limits}: {text(limit)}</p>)}
          </>}
        </section>)}
      </aside> : null

  const controls = <div className="annual-sheet-controls">
        <MoneyBasisToggle chart={text(model.title) || copy.title} mode={activeMoneyMode} onChange={setActiveMoneyMode} testId="annual-sheet-basis" />
        <Field>{copy.jump} <select value={year} onChange={event => { jump(Number(event.target.value)); setJumpReason('') }}>{model.years.map(column => <option key={column.year} value={column.year}>{column.year}</option>)}</select></Field>
        {model.jumps?.map(target => <Button type="button" key={target.id} disabled={!model.years.some(column => column.year === target.year)} onClick={event => {
          if (target.id === 'post-fire-expense') {
            // This shortcut starts a new navigation, rather than retaining an
            // inspection of another row/year and its now offscreen return target.
            setSelection(null)
            detailTrigger.current = null
            const shortcut = event.currentTarget
            requestAnimationFrame(() => shortcut.focus({ preventScroll: true }))
          }
          jump(target.year, target.rowId)
          setJumpReason(`${text(target.label)}: ${target.year}${target.reason ? ` — ${text(target.reason)}` : ''}`)
        }}>{text(target.label)} ({target.year})</Button>)}
      </div>

  return createPortal(<dialog ref={dialog} className="annual-sheet-dialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-scope`} onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="annual-sheet-layout" data-view={phone ? view : "table"}>
      <header className="annual-sheet-header">
        <div><div className="annual-sheet-title"><h2 id={`${id}-title`}>{text(model.title) || copy.title}</h2>{hasEstimates(model.rows) && <StatusChip status="est">{copy.estimated}</StatusChip>}</div><details className="annual-sheet-scope"><summary><span className="annual-scope-chevron" aria-hidden="true">›</span><span>{t('ui.annual.scope')}<small>{copy.deterministic} · {activeMoneyMode === 'real' ? `${copy.real} (${model.baseYear})` : copy.nominal}</small></span></summary><p id={`${id}-scope`}>{text(model.scope)} · {copy.deterministic} · {activeMoneyMode === 'real' ? `${copy.real} (${model.baseYear})` : copy.nominal}</p></details></div>
        <Segmented className="annual-sheet-view" aria-label={t("ui.annual.view")}><Button aria-pressed={view === "year"} onClick={() => setView("year")}>{t("ui.annual.year")}</Button><Button aria-pressed={view === "table"} onClick={() => setView("table")}>{t("ui.annual.table")}</Button></Segmented>
        {!phone && controls}
        <Button ref={closeButton} type="button" onClick={onClose}>{copy.close}</Button>
      </header>
      <div className="annual-sheet-tools">{phone && view === "year" && <div className="annual-year-step"><Button aria-label={t("ui.annual.previous")} disabled={yearIndex <= 0} onClick={() => jump(model.years[yearIndex - 1].year)}>‹</Button><strong>{year}{ageRow && <> · {text(ageRow.label)} {cellValue(ageRow.cells?.[year], year)}</>}</strong><Button aria-label={t("ui.annual.next")} disabled={yearIndex >= model.years.length - 1} onClick={() => jump(model.years[yearIndex + 1].year)}>›</Button></div>}{phone && controls}
      <p className="annual-sheet-help">{copy.choose}</p>
      <span className="annual-sheet-announcement" role="status">{jumpReason}</span>
      </div>
      <div className="annual-sheet-body">
      {phone && view === "year" && <div ref={yearList} className="annual-year-list">{renderYearRows(model.rows)}</div>}
      <div hidden={phone && view === "year"} ref={scroller} className="annual-sheet-scroll" tabIndex={0} role="region" aria-label={copy.title}>
        {model.years.length && model.rows.length ? <table className="annual-sheet-table"><caption className="annual-sheet-sr">{copy.title}: {text(model.title)}</caption><thead><tr><th scope="col">{copy.item}</th>{model.years.map(column => <th key={column.year} scope="col" id={`${id}-year-${column.year}`} ref={node => { if (node) yearHeaders.current.set(column.year, node); else yearHeaders.current.delete(column.year) }}>{column.year}</th>)}</tr></thead>{renderRows(model.rows)}</table> : <p>{copy.empty}</p>}
      </div>
      {!phone && <div className="annual-sheet-detail-column">{details ?? <p>{copy.choose}</p>}</div>}
      {phone && <Sheet lockScroll={false} open={!!selection} onClose={hideDetails} title={copy.details} closeLabel={`${copy.close}: ${copy.details}`}>{details}</Sheet>}
      </div>
    </div>
  </dialog>, document.body)
}
