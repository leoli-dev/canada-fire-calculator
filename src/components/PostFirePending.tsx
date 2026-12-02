import { useTranslation } from 'react-i18next'
import { Callout } from '../ui'

/** Temporary presentation guard. D/E replace this with reconciled breakdowns. */
export function PostFirePending({ surface }: { surface: 'income' | 'tax' | 'annual' | 'comparison' | 'summary' }) {
  const { t } = useTranslation()
  return <Callout variant="info" role="status" data-testid={`post-fire-pending-${surface}`}>{t(`postFire.pending.${surface}`)}</Callout>
}
