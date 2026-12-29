import { Icon, type IconName } from '../../components/Icon'
import type { GroupEvent } from '../../lib/messages/groupApi'
import styles from './Messages.module.css'

const ICONS: Record<GroupEvent['kind'], IconName> = {
  created: 'groups',
  joined: 'userPlus',
  left: 'signOut',
  removed: 'userMinus',
  renamed: 'pencil',
  new_keys: 'key',
}

/** Something that happened to a group: a line across the thread, not a bubble. An item of its list. */
export function EventLine({ kind, text }: { kind: GroupEvent['kind']; text: string }) {
  return (
    <li className={styles.retentionLine}>
      <Icon name={ICONS[kind]} size={14} />
      <span>{text}</span>
    </li>
  )
}
