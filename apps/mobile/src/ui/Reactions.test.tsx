import { fireEvent, screen } from '@testing-library/react-native'
import '../device/platform'
import { phone } from '../test/phone'
import { fingerRoom, hold, readerAt, show } from '../test/show'
import { QuickReactions, ReactionChips } from './Reactions'

beforeEach(() => {
  phone.reset()
  jest.useFakeTimers()
})
afterEach(() => jest.useRealTimers())

const button = (name: string) => screen.getByRole('button', { name })

describe('the reactions given', () => {
  const items = [
    { emoji: '👍', count: 2, mine: true },
    { emoji: '😂', count: 1, mine: false },
  ]

  test('say how many gave each, and which is one’s own; a tap gives it, or takes it back', async () => {
    const onToggle = jest.fn()
    await show(<ReactionChips items={items} onToggle={onToggle} onWho={() => undefined} />)
    expect(button('👍, 2 people')).toBeSelected()
    expect(button('😂, 1 person')).not.toBeSelected()
    await fireEvent.press(button('😂, 1 person'))
    expect(onToggle.mock.calls).toEqual([['😂']])
  })

  test('are as low as they look, each with room for a finger', async () => {
    const chips = <ReactionChips items={items} onWho={() => undefined} />
    const chip = () => button('😂, 1 person')
    phone.window({ fontScale: 1 })
    await show(chips)
    expect(chip()).toHaveStyle({ minHeight: 30 })
    expect(fingerRoom(chip())).toEqual([44, 44])

    phone.window({ fontScale: 2 })
    await screen.rerender(chips)
    expect(chip()).toHaveStyle({ minHeight: 44 })
    expect(fingerRoom(chip())).toEqual([44, 44])
  })

  test('held, tell who reacted, and give nothing', async () => {
    const [onToggle, onWho] = [jest.fn(), jest.fn()]
    await show(<ReactionChips items={items} onToggle={onToggle} onWho={onWho} />)
    await hold(button('👍, 2 people'), 300)
    expect(onWho).not.toHaveBeenCalled()
    onToggle.mockClear()
    await hold(button('👍, 2 people'))
    expect(onWho).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
  })

  test('tell a screen reader’s user that they can be asked who reacted', async () => {
    const onWho = jest.fn()
    await show(<ReactionChips items={items} onToggle={() => undefined} onWho={onWho} />, 'uk')
    const chip = button('👍, 2 людини')
    expect(chip.props.accessibilityActions).toEqual([{ name: 'longpress', label: 'Хто відреагував' }])
    await fireEvent(chip, 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } })
    expect(onWho).toHaveBeenCalledTimes(1)
  })

  test('where none can be given, a tap tells who reacted', async () => {
    const onWho = jest.fn()
    await show(<ReactionChips items={items} onWho={onWho} />)
    await fireEvent.press(button('😂, 1 person'))
    expect(onWho).toHaveBeenCalledTimes(1)
  })

  test('are nothing where nobody reacted', async () => {
    await show(<ReactionChips items={[]} onWho={() => undefined} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('the reactions to choose from', () => {
  const six = ['👍', '❤️', '😂', '😮', '😢', '🔥']

  test('are six at once, one’s own marked', async () => {
    const onPick = jest.fn()
    await show(<QuickReactions current="🔥" onPick={onPick} />)
    expect(screen.getAllByRole('button').map((each) => each.props.accessibilityLabel)).toEqual([...six, 'More emoji'])
    expect(button('🔥')).toBeSelected()
    expect(button('👍')).not.toBeSelected()
    await fireEvent.press(button('😮'))
    expect(onPick.mock.calls).toEqual([['😮']])
  })

  test('are all there are after a tap on the arrow', async () => {
    const onPick = jest.fn()
    await show(<QuickReactions current={null} onPick={onPick} />)
    await fireEvent.press(button('More emoji'))
    expect(screen.queryByRole('button', { name: 'More emoji' })).toBeNull()
    await readerAt('Search emoji')
    await fireEvent.changeText(screen.getByLabelText('Search emoji'), 'turtle')
    await fireEvent.press(button('turtle'))
    expect(onPick.mock.calls).toEqual([['🐢']])
  })

  test('are shown elsewhere, where the row is a part of a menu', async () => {
    const onExpand = jest.fn()
    await show(<QuickReactions current={null} onPick={() => undefined} onExpand={onExpand} />)
    await fireEvent.press(button('More emoji'))
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(button('👍')).toBeOnTheScreen()
  })
})
