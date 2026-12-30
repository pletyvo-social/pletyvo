import { createInstance } from 'i18next'
import { describe, expect, it } from 'vitest'
import { i18nOptions } from './index'

const i18n = createInstance()
await i18n.init(i18nOptions)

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

describe('"N characters left" under a comment', () => {
  const left = (lng: 'uk' | 'en', count: number) => i18n.getFixedT(lng)('comments.left', { count })

  it('takes the Ukrainian forms for one, few and many', () => {
    expect(left('uk', 1)).toBe('Залишився 1 символ')
    expect(left('uk', 3)).toBe('Залишилось 3 символи')
    expect(left('uk', 37)).toBe('Залишилось 37 символів')
    expect(left('uk', 0)).toBe('Залишилось 0 символів')
    expect(left('uk', 21)).toBe('Залишився 21 символ')
  })

  it('takes the English forms', () => {
    expect(left('en', 1)).toBe('1 character left')
    expect(left('en', 37)).toBe('37 characters left')
  })
})

describe('"N likes" on a post or comment', () => {
  const likes = (lng: 'uk' | 'en', count: number) => i18n.getFixedT(lng)('post.likes', { count })

  it('takes the Ukrainian forms for one, few and many', () => {
    expect(likes('uk', 1)).toBe('1 вподобання')
    expect(likes('uk', 3)).toBe('3 вподобання')
    expect(likes('uk', 5)).toBe('5 вподобань')
    expect(likes('uk', 0)).toBe('0 вподобань')
    expect(likes('uk', 21)).toBe('21 вподобання')
  })

  it('takes the English forms', () => {
    expect(likes('en', 1)).toBe('1 like')
    expect(likes('en', 2)).toBe('2 likes')
  })
})
