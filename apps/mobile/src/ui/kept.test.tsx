import { act, fireEvent, screen } from '@testing-library/react-native'
import { useEffect } from 'react'
import { show } from '../test/show'
import { KeptFor, useKept, useShelf } from './kept'
import { Text } from './Text'

/** What a row does later, when it may be gone. */
let later: () => void = () => undefined

function Row({ name }: { name: string }) {
  const [opened, setOpened] = useKept('opened', false)
  useEffect(() => {
    later = () => setOpened(true)
  })
  return <Text onPress={() => setOpened(!opened)}>{`${name} is ${opened ? 'open' : 'closed'}`}</Text>
}

function List({ ids }: { ids: string[] }) {
  const shelf = useShelf()
  return ids.map((id) => (
    <KeptFor key={id} shelf={shelf} id={id}>
      <Row name={id} />
    </KeptFor>
  ))
}

test('what a row was left with is there when it comes back, and belongs to it alone', async () => {
  const { rerender } = await show(<List ids={['a', 'b']} />)
  await fireEvent.press(screen.getByText('a is closed'))
  expect(screen.getByText('a is open')).toBeOnTheScreen()
  await rerender(<List ids={['b', 'c']} />)
  expect(screen.getByText('b is closed')).toBeOnTheScreen()
  expect(screen.getByText('c is closed')).toBeOnTheScreen()
  await rerender(<List ids={['a']} />)
  expect(screen.getByText('a is open')).toBeOnTheScreen()
})

test('what comes for a row that is gone is not lost', async () => {
  const { rerender } = await show(<List ids={['a']} />)
  const answered = later
  await rerender(<List ids={['b']} />)
  await act(async () => answered())
  await rerender(<List ids={['a']} />)
  expect(screen.getByText('a is open')).toBeOnTheScreen()
})

test('two answers that come one after the other both count', async () => {
  function Count() {
    const [count, setCount] = useKept('count', 0)
    const add = () => setCount((now) => now + 1)
    return (
      <Text
        onPress={() => {
          add()
          add()
        }}
      >{`${count} so far`}</Text>
    )
  }
  await show(<Count />)
  await fireEvent.press(screen.getByText('0 so far'))
  expect(screen.getByText('2 so far')).toBeOnTheScreen()
})

test('outside of a list it is what the part itself remembers', async () => {
  await show(<Row name="alone" />)
  await fireEvent.press(screen.getByText('alone is closed'))
  expect(screen.getByText('alone is open')).toBeOnTheScreen()
})
