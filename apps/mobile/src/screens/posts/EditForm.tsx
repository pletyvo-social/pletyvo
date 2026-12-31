import { errorText } from '@pletyvo/api-client/api'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { LiveText, Text } from '../../ui/Text'
import { WriteField } from '../../ui/WriteField'

type Props = {
  /** What it says now, as plain text. */
  before: string
  /** What it is to say: whoever shows the form keeps that. */
  text: string
  onChangeText: (text: string) => void
  label: string
  limit: number
  /** Whether it may be left without words: it has photos, or shares a post. */
  mayBeEmpty: boolean
  /** Someone has just asked for it: they go on writing at once. */
  autoFocus?: boolean
  /** Saves the new words; on a rejection they stay, with the reason under them. */
  onSave: (text: string) => Promise<void>
  onCancel: () => void
}

/** In place of the words of a post or a comment, to change them; only the words change. */
export function EditForm({ before, text, onChangeText, label, limit, mayBeEmpty, autoFocus = false, onSave, onCancel }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const words = text.trim()
  const left = limit - [...words].length
  const canSave = left >= 0 && (words !== '' || mayBeEmpty)

  async function save() {
    if (words === before.trim()) return onCancel()
    setBusy(true)
    setError('')
    try {
      await onSave(words)
    } catch (failure) {
      setError(errorText(failure))
    }
    setBusy(false)
  }

  return (
    <View style={styles.form}>
      <WriteField label={label} value={text} onChangeText={onChangeText} invalid={left < 0} locked={busy} autoFocus={autoFocus} />
      {error !== '' && (
        <LiveText size="small" weight="strong" tone="like" selectable>
          {error}
        </LiveText>
      )}
      <View style={styles.bar}>
        {left <= limit / 10 && (
          <Text size="tiny" weight={left < 0 ? 'strong' : 'regular'} tone={left < 0 ? 'like' : 'muted'} style={styles.counter}>
            {t('composer.left', { count: left })}
          </Text>
        )}
        <Button variant="secondary" size="sm" disabled={busy} onPress={onCancel}>
          {t('edit.cancel')}
        </Button>
        <Button size="sm" busy={busy} disabled={!canSave} onPress={() => void save()}>
          {t(busy ? 'edit.saving' : 'edit.save')}
        </Button>
      </View>
    </View>
  )
}

const useStyles = themed(() => ({
  form: { gap: space[2] },
  bar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: space[2] },
  counter: { fontVariant: ['tabular-nums'] },
}))
