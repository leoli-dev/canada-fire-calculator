import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

function seps(lang: string) {
  const parts = new Intl.NumberFormat(lang).formatToParts(1234.5)
  return {
    group: parts.find((p) => p.type === 'group')?.value ?? ',',
    decimal: parts.find((p) => p.type === 'decimal')?.value ?? '.',
  }
}

/** Normalize typed text to a plain "-1234.5" string: strips group separators
 * (and plain spaces, since fr groups with narrow no-break space), maps the
 * locale decimal mark to '.', drops stray characters, and removes leading
 * zeros so typing over a 0 can't produce "030". */
function sanitize(text: string, lang: string): string {
  const { group, decimal } = seps(lang)
  let s = text.split(group).join('').replace(/[\s  ]/g, '')
  if (decimal !== '.') s = s.split(decimal).join('.')
  s = s.replace(/[^0-9.-]/g, '')
  const neg = s.startsWith('-')
  s = s.replace(/-/g, '')
  const dot = s.indexOf('.')
  if (dot !== -1) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '')
  s = s.replace(/^0+(?=\d)/, '')
  return (neg ? '-' : '') + s
}

/** "-1234.5" -> "-1,234.5" / "-1 234,5" depending on locale. No rounding.
 * `grouping: false` keeps a calendar year as "2024". */
function formatRaw(raw: string, lang: string, grouping = true): string {
  if (raw === '' || raw === '-') return raw
  if (/[a-z]/i.test(raw)) return raw
  const { group, decimal } = seps(lang)
  const neg = raw.startsWith('-')
  const [int, frac] = (neg ? raw.slice(1) : raw).split('.')
  const grouped = grouping ? int.replace(/\B(?=(\d{3})+(?!\d))/g, group) : int
  return (neg ? '-' : '') + grouped + (frac !== undefined ? decimal + frac : '')
}

/** Drop float noise like 5.500000000000001 before displaying a stored value. */
function toRaw(value: number): string {
  return String(Number(value.toFixed(4)))
}

/**
 * Text-based numeric input: clearable with a draft supplied by the field adapter
 * when available, no leading zeros, live
 * locale-aware thousands separators, ArrowUp/Down stepping. Replaces
 * type="number" everywhere (user feedback #1/#2/#4).
 */
export function NumberInput(props: {
  value: number | null
  onChange: (v: number | null) => void
  draft?: string
  /** Return true when the field adapter handled this text as a draft. */
  onDraftChange?: (raw: string) => boolean | void
  preserveInvalidDraft?: boolean
  step?: number
  className?: string
  placeholder?: string
  id?: string
  testId?: string
  /** False for a calendar year: no thousands separator. */
  grouping?: boolean
  /** Ids of the status or error text that describes this input. */
  describedBy?: string
  invalid?: boolean
}) {
  const { i18n } = useTranslation()
  const lang = i18n.language
  const ref = useRef<HTMLInputElement>(null)
  const edited = useRef(false)
  const [focused, setFocused] = useState(false)
  const [text, setText] = useState('')
  const caretUnits = useRef<number | null>(null)

  const grouping = props.grouping ?? true
  const display = focused
    ? formatRaw(text, lang, grouping)
    : props.draft !== undefined
      ? formatRaw(props.draft, lang, grouping)
      : props.value === null
      ? ''
      : formatRaw(toRaw(props.value), lang, grouping)

  // After formatting inserts/removes separators, restore the caret to sit
  // after the same count of significant characters it was at before.
  useLayoutEffect(() => {
    if (caretUnits.current === null || !ref.current) return
    const target = caretUnits.current
    caretUnits.current = null
    const val = ref.current.value
    const { decimal } = seps(lang)
    let pos = 0
    let seen = 0
    while (pos < val.length && seen < target) {
      const ch = val[pos]
      if (/[0-9-]/.test(ch) || ch === decimal) seen++
      pos++
    }
    ref.current.setSelectionRange(pos, pos)
  })

  function commit(raw: string) {
    if (raw === '' || raw === '-') {
      props.onChange(null)
      return
    }
    const n = Number(raw)
    if (Number.isFinite(n)) props.onChange(n)
  }

  return (
    <input
      ref={ref}
      id={props.id}
      data-testid={props.testId}
      aria-describedby={props.describedBy}
      aria-invalid={props.invalid || undefined}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      className={props.className}
      placeholder={props.placeholder}
      value={display}
      onFocus={() => {
        edited.current = false
        setText(props.draft ?? (props.value === null ? '' : toRaw(props.value)))
        setFocused(true)
      }}
      onBlur={() => {
        // Valid text was committed on change; adapters handled drafts there too.
        // Only legacy nullable controls need a deferred empty commit.
        if (edited.current && !props.onDraftChange && (text === '' || text === '-')) commit(text)
        edited.current = false
        setFocused(false)
      }}
      onChange={(e) => {
        edited.current = true
        const el = e.target
        const before = el.value.slice(0, el.selectionStart ?? el.value.length)
        const preserveText = props.preserveInvalidDraft && /[a-z]/i.test(el.value)
        caretUnits.current = preserveText ? null : sanitize(before, lang).length
        const raw = preserveText ? el.value : sanitize(el.value, lang)
        setText(raw)
        const handledAsDraft = props.onDraftChange?.(raw) === true
        if (!handledAsDraft && raw !== '' && raw !== '-') commit(raw)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        const step = props.step ?? 1
        const next = (props.value ?? 0) + (e.key === 'ArrowUp' ? step : -step)
        if (!Number.isFinite(next)) return
        setText(toRaw(next))
        if (props.onDraftChange?.(toRaw(next)) !== true) props.onChange(next)
      }}
    />
  )
}

/**
 * The same text input, but it records only when the field is left, the way a
 * statement line or a split amount should: typing 15000 never records 1, 15,
 * 150 and 1500 on the way. Leaving it empty records `null` (unknown, never 0);
 * leaving it untouched records nothing.
 */
export function CommitNumberInput(props: {
  value: number | null
  onCommit: (v: number | null) => void
  testId?: string
  id?: string
  className?: string
  placeholder?: string
  grouping?: boolean
  step?: number
  ariaLabel?: string
}) {
  // A ref, not state: the input's own blur handler reports an emptied field in
  // the same event that bubbles up to the wrapper, before React re-renders.
  const pending = useRef<{ value: number | null } | null>(null)
  const [shown, setShown] = useState<number | null | undefined>(undefined)
  return <span className="commit-number" onBlur={() => {
    const next = pending.current
    pending.current = null
    setShown(undefined)
    if (next && next.value !== props.value) props.onCommit(next.value)
  }}>
    <NumberInput id={props.id} testId={props.testId} className={props.className} placeholder={props.placeholder}
      grouping={props.grouping} step={props.step} value={shown === undefined ? props.value : shown}
      onChange={value => { pending.current = { value }; setShown(value) }} />
  </span>
}
