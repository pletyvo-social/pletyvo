import { act, screen } from '@testing-library/react-native'
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { getByGestureTestId } from 'react-native-gesture-handler/jest-utils'
import { showPage } from '../test/page'
import { phone } from '../test/phone'
import { sorter } from '../test/touch'
import { Screen } from './Screen'
import { Sortable } from './Sortable'
import { Text } from './Text'

const moved = jest.fn()
/** Gives the page other parts. */
let put: (items: string[]) => void

/** Three in a row, 100 wide each and 80 high, 10 apart. */
function Page({ start = ['a', 'b', 'c', 'd', 'e'], disabled }: { start?: string[]; disabled?: boolean }) {
  const [items, setItems] = useState(start)
  useEffect(() => {
    put = setItems
  }, [])
  return (
    <Sortable
      items={items}
      keyOf={(item) => item}
      columns={3}
      gap={10}
      disabled={disabled}
      draw={(item, at, held) => <Text testID={held ? 'held' : 'part'}>{`${item}${at + 1}`}</Text>}
      onMove={(from, to) => {
        moved(from, to)
        setItems((now) => {
          const next = [...now]
          next.splice(to, 0, ...next.splice(from, 1))
          return next
        })
      }}
      last={
        <View key="last">
          <Text>add</Text>
        </View>
      }
    />
  )
}

const order = () => screen.getAllByTestId('part', { includeHiddenElements: true }).map(({ props }) => props.children)
const heldNow = () => screen.queryByTestId('held', { includeHiddenElements: true })?.props.children

async function open(page = <Page />) {
  jest.useFakeTimers()
  await showPage(<Screen>{page}</Screen>)
  return sorter(screen, { width: 320, height: 80 })
}

beforeEach(() => {
  moved.mockClear()
  phone.window({ fontScale: 1 })
})
afterEach(() => phone.reset())

test('shows its parts in their order, and what stands after them', async () => {
  await open()
  expect(order()).toEqual(['a1', 'b2', 'c3', 'd4', 'e5'])
  expect(screen.getByText('add')).toBeOnTheScreen()
  expect(heldNow()).toBeUndefined()
})

test('one holds a part and drags it: the others give way at once, and it is put there as one lets go', async () => {
  const finger = await open()
  await finger.hold([20, 20])
  expect(heldNow()).toBe('a1')
  await finger.drag([240, 30])
  expect(order()).toEqual(['b1', 'c2', 'a3', 'd4', 'e5'])
  // Its place is an empty one, and what one holds is there only for the eye.
  expect(screen.getAllByTestId('cell', { includeHiddenElements: true }).map(({ props }) => StyleSheet.flatten(props.style).opacity)).toEqual([
    ...[undefined, undefined, 0, undefined, undefined],
  ])
  expect(screen.queryByTestId('held')).toBeNull()
  expect(moved).not.toHaveBeenCalled()

  await finger.drop()
  expect(moved.mock.calls).toEqual([[0, 2]])
  expect(order()).toEqual(['b1', 'c2', 'a3', 'd4', 'e5'])
  expect(heldNow()).toBeUndefined()
})

test('it goes to a row further down, and to the very end, but not after what stands there', async () => {
  const finger = await open()
  await finger.hold([130, 20])
  await finger.drag([300, 160])
  expect(order()).toEqual(['a1', 'c2', 'd3', 'e4', 'b5'])
  await finger.drop()
  expect(moved.mock.calls).toEqual([[1, 4]])
})

test('put back where it was, nothing has changed', async () => {
  const finger = await open()
  await finger.hold([20, 20])
  await finger.drag([240, 30])
  await finger.drag([25, 25])
  await finger.drop()
  expect(moved).not.toHaveBeenCalled()
  expect(order()).toEqual(['a1', 'b2', 'c3', 'd4', 'e5'])
  expect(heldNow()).toBeUndefined()
})

test('when the phone takes the finger for itself, it goes back', async () => {
  const finger = await open()
  await finger.hold([20, 20])
  await finger.drag([240, 30])
  await finger.lose()
  expect(moved).not.toHaveBeenCalled()
  expect(order()).toEqual(['a1', 'b2', 'c3', 'd4', 'e5'])
})

test('a hold beside the parts holds none of them', async () => {
  const finger = await open()
  await finger.hold([250, 120])
  await finger.drag([20, 20])
  await finger.drop()
  expect(moved).not.toHaveBeenCalled()
  expect(order()).toEqual(['a1', 'b2', 'c3', 'd4', 'e5'])
})

test('one can be moved again and again', async () => {
  const finger = await open()
  await finger.move([20, 20], [130, 20])
  await finger.move([20, 20], [130, 20])
  expect(moved.mock.calls).toEqual([
    [0, 1],
    [0, 1],
  ])
  expect(order()).toEqual(['a1', 'b2', 'c3', 'd4', 'e5'])
})

test('it takes a hold, and none while they are locked', async () => {
  await open()
  const hand = () => getByGestureTestId('sortable') as unknown as { config: { enabled: boolean; activateAfterLongPress: number } }
  expect(hand().config).toMatchObject({ enabled: true, activateAfterLongPress: 300 })
  await screen.unmount()
  await open(<Page disabled />)
  expect(hand().config).toMatchObject({ enabled: false })
})

test('when others come meanwhile, one lets go of it, and nothing is moved', async () => {
  const finger = await open()
  await finger.hold([20, 20])
  await finger.drag([240, 30])
  await act(async () => put(['a', 'b', 'c', 'd', 'e', 'f']))
  expect(heldNow()).toBeUndefined()
  expect(order()).toEqual(['a1', 'b2', 'c3', 'd4', 'e5', 'f6'])
  await finger.drop()
  expect(moved).not.toHaveBeenCalled()
  expect(order()).toEqual(['a1', 'b2', 'c3', 'd4', 'e5', 'f6'])
})

test('a single part has nowhere to go', async () => {
  const finger = await open(<Page start={['a']} />)
  await finger.hold([20, 20])
  expect(heldNow()).toBeUndefined()
})
