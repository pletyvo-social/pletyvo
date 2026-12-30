import { type IconName, icons } from '@pletyvo/core/icons'
import { themes } from '@pletyvo/core/themes'
import type { Language } from '@pletyvo/i18n'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { pickLanguage } from '../src/i18n'
import { ThemeProvider, useTheme } from '../src/theme/ThemeProvider'
import { ask } from '../src/ui/ask'
import { Avatar } from '../src/ui/Avatar'
import { Badge } from '../src/ui/Badge'
import { Button, IconButton } from '../src/ui/Button'
import { Card, CardTitle } from '../src/ui/Card'
import { CheckRow, Choice, Select, SwitchRow } from '../src/ui/Choice'
import { FilterTabs } from '../src/ui/FilterTabs'
import { Icon } from '../src/ui/Icon'
import { LoadState } from '../src/ui/LoadState'
import { Logo } from '../src/ui/Logo'
import { Menu } from '../src/ui/Menu'
import { Questions } from '../src/ui/Questions'
import { Screen } from '../src/ui/Screen'
import { Sheet } from '../src/ui/Sheet'
import { LiveText, Text } from '../src/ui/Text'
import { TextField } from '../src/ui/TextField'

/*
 * Every basic part on one page, for looking at them on a phone: in both
 * schemes, both languages and with the largest text. Its own words are for
 * whoever works on the app, so they aren't in the locales.
 */

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 } as const

function Settings() {
  const { theme, setTheme } = useTheme()
  const { t, i18n } = useTranslation()
  return (
    <Card>
      <Logo />
      <FilterTabs
        label="Scheme"
        value={theme.id}
        options={themes.map(({ id, nameKey }) => ({ value: id, label: t(`theme.${nameKey}` as 'theme.zatyshok') }))}
        onChange={(id) => setTheme(themes.find((each) => each.id === id) ?? theme)}
      />
      <FilterTabs<Language>
        label="Language"
        value={i18n.resolvedLanguage as Language}
        options={[
          { value: 'uk', label: 'Українська' },
          { value: 'en', label: 'English' },
        ]}
        onChange={(language) => void pickLanguage(language)}
      />
    </Card>
  )
}

function Words() {
  return (
    <Card>
      <CardTitle count={12}>Друзі</CardTitle>
      {(['tiny', 'small', 'body', 'title', 'heading', 'big'] as const).map((size) => (
        <Text key={size} size={size}>
          {size}: Жовтий ґанок, їжак і щур
        </Text>
      ))}
      <Text tone="muted">
        Приглушений, <Text tone="link">посилання</Text>, <Text weight="strong">важливе</Text>
      </Text>
      <LiveText tone="like">Щось пішло не так. Спробуйте ще раз.</LiveText>
    </Card>
  )
}

function Buttons() {
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState('ask()')
  return (
    <Card>
      <CardTitle>Кнопки</CardTitle>
      <View style={row}>
        <Button
          busy={busy}
          onPress={() => {
            setBusy(true)
            setTimeout(() => setBusy(false), 2000)
          }}
        >
          Зберегти
        </Button>
        <Button variant="secondary" icon="plus" size="sm">
          Додати
        </Button>
        <Button
          variant="danger"
          onPress={async () => {
            const yes = await ask({ title: 'Видалити допис?', body: 'Його не можна буде повернути.', confirm: 'Видалити' })
            setAnswer(yes ? 'yes' : 'no')
          }}
        >
          {`Видалити (${answer})`}
        </Button>
        <Button disabled>Вимкнено</Button>
      </View>
      <Button variant="secondary">Довга назва кнопки, яка не поміщається в один рядок вузького телефона</Button>
      <View style={row}>
        <IconButton icon="heart" label="Вподобати" />
        <IconButton icon="heart" label="Вподобано" color="like" filled />
        <IconButton icon="close" label="Закрити" disabled />
        <Menu
          label="Дії з дописом"
          items={[
            { id: 'edit', label: 'Редагувати', icon: 'pencil', onSelect: () => setAnswer('edit') },
            { id: 'line', separator: true },
            {
              id: 'delete',
              label: 'Видалити',
              icon: 'trash',
              onSelect: () => void ask({ title: 'Видалити допис?', confirm: 'Видалити' }).then((yes) => setAnswer(`menu: ${yes}`)),
            },
          ]}
        />
      </View>
    </Card>
  )
}

const audiences = [
  { value: 'friends', label: 'Друзі', hint: 'Лише ті, кого ви додали' },
  { value: 'all', label: 'Усі' },
  { value: 'none', label: 'Ніхто', disabled: true },
] as const
type Audience = (typeof audiences)[number]['value']

function Fields() {
  const [who, setWho] = useState<Audience>('friends')
  const [about, setAbout] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [on, setOn] = useState(true)
  return (
    <Card>
      <CardTitle>Поля</CardTitle>
      <TextField label="Ім’я користувача" lead="@" suffix="@pletyvo.net.ua" hint="Лише латиниця, цифри й _" autoCapitalize="none" />
      <TextField label="Пароль" secret error="Невірна пошта або пароль" />
      <TextField
        label="Про себе"
        multiline
        value={about}
        onChangeText={setAbout}
        aside={<Text size="tiny" tone="muted">{`${about.length} / 500`}</Text>}
        placeholder="Кілька слів про те, чим ви живете"
      />
      <Choice label="Хто бачить" value={who} options={audiences} onChange={setWho} />
      <Select label="Хто бачить" value={who} options={audiences} onChange={setWho} />
      <CheckRow label="Погоджуюся з правилами сервера" checked={agreed} onChange={setAgreed} />
      <SwitchRow label="Сповіщення" hint="На цьому телефоні" on={on} onChange={setOn} />
      <SwitchRow label="Вимкнений перемикач" on={!on} disabled onChange={setOn} />
    </Card>
  )
}

function Sheets() {
  const [open, setOpen] = useState<'form' | 'second' | 'tall' | 'long' | null>(null)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [next, setNext] = useState(false)
  return (
    <Card>
      <CardTitle>{`Аркуші: ${open ?? 'закрито'}`}</CardTitle>
      <View style={row}>
        <Button variant="secondary" onPress={() => setOpen('form')}>
          З полем
        </Button>
        <Button variant="secondary" onPress={() => setOpen('tall')}>
          Багато полів
        </Button>
        <Button variant="secondary" onPress={() => setOpen('long')}>
          Довгий
        </Button>
      </View>
      <Sheet
        title="Нова група"
        open={open === 'form'}
        busy={busy}
        onClose={() => setOpen(null)}
        onClosed={() => {
          if (next) setOpen('second')
          setNext(false)
        }}
      >
        <TextField label="Назва" value={name} onChangeText={setName} />
        <TextField label="Опис" multiline />
        <Button
          busy={busy}
          onPress={() => {
            setBusy(true)
            void pause(1500).then(() => {
              setBusy(false)
              setNext(true)
              setOpen(null)
            })
          }}
        >
          Зберегти, далі другий
        </Button>
      </Sheet>
      <Sheet title="Другий, після першого" open={open === 'second'} onClose={() => setOpen(null)}>
        <Text>{`Назва: ${name}`}</Text>
      </Sheet>
      <Sheet title="Багато полів" open={open === 'tall'} onClose={() => setOpen(null)}>
        {['Перше', 'Друге', 'Третє', 'Четверте'].map((label) => (
          <TextField key={label} label={label} />
        ))}
        <TextField label="Останнє" multiline />
        <Button onPress={() => setOpen(null)}>Готово</Button>
      </Sheet>
      <Sheet title="Правила" open={open === 'long'} onClose={() => setOpen(null)}>
        {Array.from({ length: 30 }, (_, index) => (
          <Text key={index}>{`${index + 1}. Будьте чемні. Не публікуйте чужого без дозволу.`}</Text>
        ))}
      </Sheet>
    </Card>
  )
}

function Pictures() {
  return (
    <Card>
      <CardTitle>Аватари, позначки, піктограми</CardTitle>
      <View style={row}>
        <Avatar initial="О" color="badge" />
        <Avatar initial="Г" color="neutral" shape="square" />
        <Avatar initial="П" color="active" dashed />
        <Avatar initial="Р" color="header-control" size={64} ring />
        <Avatar initial="З" color="badge" banned size={64} />
        <Badge count={7} label="7 нових" />
        <Badge count={120} label="120 нових" />
      </View>
      <View style={row}>
        {(Object.keys(icons) as IconName[]).map((name) => (
          <Icon key={name} name={name} />
        ))}
      </View>
    </Card>
  )
}

export function Parts() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <ThemeProvider>
            <Page />
            <Questions />
          </ThemeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}

function Page() {
  const { colors } = useTheme().theme
  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.header }}>
      <Screen refresh={() => pause(1500)}>
        <Settings />
        <Words />
        <Buttons />
        <Fields />
        <Sheets />
        <Pictures />
        <Card>
          <LoadState failed={false} onRetry={() => undefined} />
          <LoadState failed onRetry={() => undefined} />
        </Card>
      </Screen>
    </SafeAreaView>
  )
}
