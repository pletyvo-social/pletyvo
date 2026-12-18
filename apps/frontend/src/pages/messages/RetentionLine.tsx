import { useTranslation } from 'react-i18next'
import { Icon } from '../../components/Icon'
import styles from './Messages.module.css'
import { retentionSentence } from './retentionText'

/** A change of how long the chat keeps messages: a line across the thread, not a bubble. */
export function RetentionLine({ value, mine, name }: { value: string; mine: boolean; name: string }) {
  const { t } = useTranslation()
  return (
    <p className={styles.retentionLine}>
      <Icon name="clock" size={14} />
      {retentionSentence(t, { value, mine, name })}
    </p>
  )
}
