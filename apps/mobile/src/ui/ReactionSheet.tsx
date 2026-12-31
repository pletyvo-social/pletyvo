import { useTranslation } from 'react-i18next'
import { QuickReactions } from './Reactions'
import { Sheet } from './Sheet'

type Props = {
  open: boolean
  /** One's own reaction. */
  current: string | null
  onPick: (emoji: string) => void
  onClose: () => void
}

/** Where a reaction to a comment is chosen: six at once, and every emoji there is. */
export function ReactionSheet({ open, current, onPick, onClose }: Props) {
  const { t } = useTranslation()
  return (
    <Sheet title={t('reactions.title')} open={open} onClose={onClose}>
      <QuickReactions
        current={current}
        onPick={(emoji) => {
          onClose()
          onPick(emoji)
        }}
      />
    </Sheet>
  )
}
