import { useTranslation } from 'react-i18next'

export function useCad(fractionDigits = 0) {
  const { i18n } = useTranslation()
  const fmt = new Intl.NumberFormat(i18n.language, {
    style: 'currency',
    currency: 'CAD',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })
  return (v: number) => fmt.format(v)
}

/** Item detail keeps cents when present, while whole-dollar amounts stay compact. */
export function useCadDetail() {
  const whole = useCad()
  const cents = useCad(2)
  return (value: number) => Math.abs(value - Math.round(value)) <= Number.EPSILON * Math.max(1, Math.abs(value)) * 8 ? whole(value) : cents(value)
}

/** CAD is stated once below each chart; use the narrow symbol on compact axes. */
export function useCadCompact() {
  const { i18n } = useTranslation()
  const fmt = new Intl.NumberFormat(i18n.language, {
    style: 'currency',
    currency: 'CAD',
    currencyDisplay: 'narrowSymbol',
    notation: 'compact',
    maximumFractionDigits: 1,
  })
  return (v: number) => fmt.format(v)
}
