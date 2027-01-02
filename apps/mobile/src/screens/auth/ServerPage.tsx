import { checkServer, serverAddress } from '@pletyvo/core/serverAddress'
import Constants from 'expo-constants'
import { router } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Linking, type TextInputInstance } from 'react-native'
import { FIRST_SERVER } from '../../device/settings'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { Icon } from '../../ui/Icon'
import { Row, Rows } from '../../ui/Row'
import { Screen } from '../../ui/Screen'
import { Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { useServer } from './ServerProvider'

/** Where to look for a server that takes new people. */
export const SERVERS_URL = 'https://pletyvo.social'

const plainHttp = Constants.expoConfig?.extra?.plainHttp === true

/** Where the person's account is, or is going to be. */
export function ServerPage() {
  const { t } = useTranslation()
  const { address, turnTo } = useServer()
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const field = useRef<TextInputInstance>(null)
  /** Goes up with each question to a server, and once nobody waits for its answer. */
  const turn = useRef(0)

  useEffect(
    () => () => {
      turn.current++
    },
    [],
  )

  function change(text: string) {
    turn.current++
    setTyped(text)
    setError(undefined)
    setBusy(false)
  }

  function refuse(why: 'address' | 'unreachable' | 'notPletyvo' | 'tooOld', host = '') {
    setError(t(`phone.server.errors.${why}`, { host }))
    field.current?.focus()
  }

  async function goOn(to: string | null) {
    if (busy) return
    setError(undefined)
    if (!to) return refuse('address')
    const mine = ++turn.current
    setBusy(true)
    const check = await checkServer(to)
    if (turn.current !== mine) return
    setBusy(false)
    if (!check.ok) return refuse(check.why, new URL(to).host)
    turnTo(check)
    router.back()
  }

  const submit = () => void goOn(serverAddress(typed, plainHttp))
  return (
    <Screen>
      <Card>
        <Text>{t('phone.server.about')}</Text>
        <TextField
          ref={field}
          label={t('phone.server.address')}
          hint={t('phone.server.hint')}
          value={typed}
          onChangeText={change}
          error={error}
          autoFocus
          keyboardType="url"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          returnKeyType="go"
          submitBehavior="submit"
          onSubmitEditing={submit}
        />
        <Button busy={busy} onPress={submit}>
          {t('phone.server.submit')}
        </Button>
      </Card>
      <Card>
        <Rows>
          {address !== FIRST_SERVER && (
            <Row label={new URL(FIRST_SERVER).host} icon="globe" disabled={busy} onPress={() => void goOn(FIRST_SERVER)} />
          )}
          <Row
            label={t('auth.closed.findServer')}
            icon="search"
            end={<Icon name="external" size={18} color="text-muted" />}
            role="link"
            onPress={() => void Linking.openURL(SERVERS_URL)}
          />
        </Rows>
      </Card>
    </Screen>
  )
}
