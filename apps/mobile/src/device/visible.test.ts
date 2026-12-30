import { AppState, type AppStateStatus } from 'react-native'
import { visible } from './visible'

test('counts as in view while a system sheet is over the app', () => {
  const listeners = new Set<(state: AppStateStatus) => void>()
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    listeners.add(listener as (state: AppStateStatus) => void)
    return { remove: () => void listeners.delete(listener as (state: AppStateStatus) => void) } as never
  })
  const become = (state: AppStateStatus) => {
    AppState.currentState = state
    for (const listener of listeners) listener(state)
  }
  AppState.currentState = 'active'
  const changed = jest.fn()
  const stop = visible.onChange(() => changed(visible.now()))

  become('inactive')
  expect(visible.now()).toBe(true)
  become('active')
  expect(changed).not.toHaveBeenCalled()
  become('inactive')
  become('background')
  become('active')
  expect(changed.mock.calls).toEqual([[false], [true]])

  stop()
  become('background')
  expect(changed).toHaveBeenCalledTimes(2)
})
