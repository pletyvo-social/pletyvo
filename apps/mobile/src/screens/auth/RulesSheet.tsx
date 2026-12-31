import type { InstanceInfo } from '@pletyvo/core/instance'
import { useTranslation } from 'react-i18next'
import { Button } from '../../ui/Button'
import { Sheet } from '../../ui/Sheet'
import { Text } from '../../ui/Text'
import { RulesList } from './RulesList'

type Props = {
  server: Pick<InstanceInfo, 'host' | 'rules'>
  open: boolean
  onClose: () => void
  /** Offers to accept the rules where they are read. */
  onAccept?: () => void
}

/** The rules over a form, which stays as it is. */
export function RulesSheet({ server, open, onClose, onAccept }: Props) {
  const { t } = useTranslation()
  return (
    <Sheet title={t('auth.rules.title')} open={open} onClose={onClose}>
      <Text size="small" tone="muted">
        {server.host}
      </Text>
      <RulesList rules={server.rules} />
      {onAccept && (
        <Button
          onPress={() => {
            onAccept()
            onClose()
          }}
        >
          {t('auth.rules.accept')}
        </Button>
      )}
    </Sheet>
  )
}
