import { describe, expect, it } from 'vitest'
import i18n from './index'

describe('"Friends from N other servers"', () => {
  const sentence = (lng: 'uk' | 'en', count: number) => i18n.getFixedT(lng)('feed.yourServerFriends', { count })

  it('takes the Ukrainian forms for one, few and many, and its own sentence for none', () => {
    expect(sentence('uk', 0)).toBe(
      'Дружити можна й з людьми з інших серверів: вони бачитимуть вас так само, як і ви їх.',
    )
    expect(sentence('uk', 1)).toBe('Друзі з 1 іншого сервера бачать вас так само, як і ви їх.')
    expect(sentence('uk', 3)).toBe('Друзі з 3 інших серверів бачать вас так само, як і ви їх.')
    expect(sentence('uk', 5)).toBe('Друзі з 5 інших серверів бачать вас так само, як і ви їх.')
    expect(sentence('uk', 21)).toBe('Друзі з 21 іншого сервера бачать вас так само, як і ви їх.')
  })

  it('takes the English forms', () => {
    expect(sentence('en', 0)).toBe("You can be friends with people on other servers too: they'll see you just as you see them.")
    expect(sentence('en', 1)).toBe('Friends from 1 other server see you just as you see them.')
    expect(sentence('en', 3)).toBe('Friends from 3 other servers see you just as you see them.')
  })
})
