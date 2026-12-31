import { act, fireEvent, screen } from '@testing-library/react-native'
import { createRef, useState } from 'react'
import { StyleSheet } from 'react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { insertAt, WriteField, type Writing } from './WriteField'

test('an emoji goes where the cursor is', () => {
  expect(insertAt('Hello', { start: 2, end: 2 }, '😀')).toEqual({ text: 'He😀llo', caret: 4 })
  expect(insertAt('Hello', { start: 1, end: 4 }, '👍')).toEqual({ text: 'H👍o', caret: 3 })
  // The words were changed meanwhile, without the field.
  expect(insertAt('Hi', { start: 5, end: 9 }, '👍')).toEqual({ text: 'Hi👍', caret: 4 })
})

const writing = createRef<Writing>()
function Field({ start = '', locked = false, onWrite = () => undefined }: { start?: string; locked?: boolean; onWrite?: (text: string) => void }) {
  const [text, setText] = useState(start)
  return (
    <WriteField
      ref={writing}
      label="Your comment"
      placeholder="Write a comment…"
      value={text}
      locked={locked}
      onChangeText={(words) => {
        onWrite(words)
        setText(words)
      }}
    />
  )
}
const field = () => screen.getByLabelText('Your comment')
const select = (start: number, end: number) => fireEvent(field(), 'selectionChange', { nativeEvent: { selection: { start, end } } })

test('puts it at the cursor, and moves the cursor behind it until the person moves it', async () => {
  await show(<Field start="Hello" />)
  await act(async () => writing.current?.insert('!'))
  expect(field().props).toMatchObject({ value: 'Hello!', selection: { start: 6, end: 6 } })
  await select(1, 5)
  expect(field().props.selection).toBeUndefined()
  await act(async () => writing.current?.insert('😀'))
  await act(async () => writing.current?.insert('👍'))
  expect(field().props).toMatchObject({ value: 'H😀👍!', selection: { start: 5, end: 5 } })
  await fireEvent.changeText(field(), 'H😀👍a!')
  expect(field().props.selection).toBeUndefined()
})

test('keeps its words and the keyboard while they are being sent', async () => {
  const onWrite = jest.fn()
  await show(<Field start="Hello" locked onWrite={onWrite} />)
  await fireEvent.changeText(field(), 'Hello, you')
  await act(async () => writing.current?.insert('!'))
  expect(onWrite).not.toHaveBeenCalled()
  expect(field().props.value).toBe('Hello')
  expect(field().props.editable).not.toBe(false)
})

test('is drawn as the one that is written in while it has the cursor', async () => {
  await show(<Field />)
  const border = () => StyleSheet.flatten(field().props.style).borderColor
  const before = border()
  await fireEvent(field(), 'focus')
  expect(border()).not.toBe(before)
  await fireEvent(field(), 'blur')
  expect(border()).toBe(before)
})

test('may grow higher where the text is larger', async () => {
  const highest = () => StyleSheet.flatten(screen.getByLabelText('Повідомлення').props.style).maxHeight
  phone.window({ fontScale: 1.5 })
  await show(<WriteField label="Повідомлення" value="" onChangeText={jest.fn()} most={120} />)
  expect(highest()).toBe(180)
})
