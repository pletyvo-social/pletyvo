import { zatyshok, zharyna } from '@pletyvo/core/themes'
import { render, screen, userEvent, waitFor } from '@testing-library/react-native'
import { Appearance, NativeModules, Text, useColorScheme } from 'react-native'
import { phone } from '../test/phone'
import { themed } from './themed'
import { ThemeProvider, useTheme } from './ThemeProvider'

beforeEach(phone.reset)

const useStyles = themed((color) => ({ page: { backgroundColor: color.bg } }))

/** A press on it picks «Жарина». */
function Page() {
  const { theme, setTheme } = useTheme()
  const styles = useStyles()
  return (
    <Text style={styles.page} onPress={() => setTheme(zharyna)}>
      {theme.id}
    </Text>
  )
}

const start = () => render(<Page />, { wrapper: ThemeProvider })

test('starts in the default scheme', async () => {
  await start()
  expect(screen.getByText('zatyshok')).toHaveStyle({ backgroundColor: zatyshok.colors.bg })
})

test('shows the picked scheme at once, and starts in it the next time', async () => {
  await start()
  await userEvent.press(screen.getByText('zatyshok'))
  expect(screen.getByText('zharyna')).toHaveStyle({ backgroundColor: zharyna.colors.bg })

  await screen.unmount()
  await start()
  expect(screen.getByText('zharyna')).toBeOnTheScreen()
})

test("the phone's own parts follow: its keyboard, its questions, its calendar", async () => {
  const follow = jest.spyOn(Appearance, 'setColorScheme')
  await start()
  expect(follow).toHaveBeenLastCalledWith('light')
  await userEvent.press(screen.getByText('zatyshok'))
  expect(follow).toHaveBeenLastCalledWith('dark')
})

test("the clock at the top can be read in the shown scheme, whatever the phone's own mode", async () => {
  jest.mocked(useColorScheme).mockReturnValue('dark')
  const words = jest.mocked(NativeModules.StatusBarManager.setStyle)
  await start()
  await waitFor(() => expect(words.mock.lastCall?.[0]).toBe('dark-content'))
  await userEvent.press(screen.getByText('zatyshok'))
  await waitFor(() => expect(words.mock.lastCall?.[0]).toBe('light-content'))
})
