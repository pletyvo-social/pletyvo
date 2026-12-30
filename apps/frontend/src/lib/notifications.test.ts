import type { ActorSummary, NotificationView } from '@pletyvo/types'
import { describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { badgeText, notificationMessage, notificationPath, SETTING_GROUPS, typesOf, withMuted } from './notifications'

const actor = (username: string, displayName: string | null, type: 'person' | 'group' = 'person'): ActorSummary => ({
  id: `${username}-id`,
  type,
  username,
  handle: `@${username}@pletyvo.example`,
  displayName,
  verified: false,
  url: `https://pletyvo.example/${type === 'group' ? 'g' : 'u'}/${username}`,
  avatar: null,
  persona: null,
})

const olena = actor('olena', 'Олена Коваль')
const ivan = actor('ivan', null)
const cats = actor('kyiv_cats', 'Коти Києва', 'group')
const me = actor('me', 'Я')

const view = (over: Partial<NotificationView>): NotificationView => ({
  id: '0190a1b2-0000-7000-8000-000000000001',
  type: 'friend_request',
  actors: [olena],
  actorCount: 1,
  post: null,
  comment: null,
  group: null,
  friendship: null,
  emoji: null,
  read: false,
  createdAt: '2026-12-12T10:00:00.000Z',
  ...over,
})

describe('badgeText', () => {
  it('shows nothing for none, the number up to 99, and 99+ past it', () => {
    expect(badgeText(0)).toBe('')
    expect(badgeText(1)).toBe('1')
    expect(badgeText(99)).toBe('99')
    expect(badgeText(100)).toBe('99+')
  })
})

describe('notificationMessage', () => {
  // As <Trans> shows it, the <b> tags aside.
  const text = (lng: 'uk' | 'en', v: NotificationView) => {
    const { key, values } = notificationMessage(v)
    return i18n.getFixedT(lng)(key, values)
  }

  it('names the person, by display name or else username', () => {
    expect(text('uk', view({ type: 'friend_request' }))).toBe('<b>Олена Коваль</b> хоче дружити з вами')
    expect(text('en', view({ type: 'friend_accepted', actors: [ivan] }))).toBe('<b>ivan</b> accepted your friend request')
  })

  it('counts the others of a group, with plural forms', () => {
    const likes = (count: number) =>
      view({
        type: 'like',
        actors: [olena, ivan],
        actorCount: count,
        post: { id: 'p', excerpt: 'Привіт', wall: me },
      })
    expect(text('uk', likes(1))).toBe('Ваш допис вподобали: <b>Олена Коваль</b>')
    expect(text('uk', likes(2))).toBe('Ваш допис вподобали <b>Олена Коваль</b> та ще 1 людина')
    expect(text('uk', likes(4))).toBe('Ваш допис вподобали <b>Олена Коваль</b> та ще 3 людини')
    expect(text('uk', likes(6))).toBe('Ваш допис вподобали <b>Олена Коваль</b> та ще 5 людей')
    expect(text('en', likes(1))).toBe('<b>Олена Коваль</b> liked your post')
    expect(text('en', likes(2))).toBe('<b>Олена Коваль</b> and 1 other liked your post')
    expect(text('en', likes(4))).toBe('<b>Олена Коваль</b> and 3 others liked your post')
  })

  it('names the group of the group types', () => {
    expect(text('uk', view({ type: 'group_join_request', group: cats }))).toBe(
      '<b>Олена Коваль</b> хоче вступити до групи «Коти Києва»',
    )
    expect(text('en', view({ type: 'group_join_approved', group: cats }))).toBe(
      'Your request to join “Коти Києва” was approved',
    )
  })
})

describe('notificationMessage for a liked comment', () => {
  const text = (lng: 'uk' | 'en', v: NotificationView) => {
    const { key, values } = notificationMessage(v)
    return i18n.getFixedT(lng)(key, values)
  }
  const liked = (count: number) =>
    view({
      type: 'like',
      actors: [olena, ivan],
      actorCount: count,
      post: { id: 'p', excerpt: 'Допис', wall: cats },
      comment: { id: 'c', excerpt: 'Коментар' },
    })

  it('says the comment was liked, with plural forms for the others', () => {
    expect(text('en', liked(1))).toBe('<b>Олена Коваль</b> liked your comment')
    expect(text('en', liked(2))).toBe('<b>Олена Коваль</b> and 1 other liked your comment')
    expect(text('en', liked(4))).toBe('<b>Олена Коваль</b> and 3 others liked your comment')
    expect(text('uk', liked(1))).toBe('Ваш коментар вподобали: <b>Олена Коваль</b>')
    expect(text('uk', liked(2))).toBe('Ваш коментар вподобали <b>Олена Коваль</b> та ще 1 людина')
    expect(text('uk', liked(4))).toBe('Ваш коментар вподобали <b>Олена Коваль</b> та ще 3 людини')
    expect(text('uk', liked(6))).toBe('Ваш коментар вподобали <b>Олена Коваль</b> та ще 5 людей')
  })

  it('leaves likes of a post as they were', () => {
    const post = view({ type: 'like', post: { id: 'p', excerpt: 'Допис', wall: me } })
    expect(notificationMessage(post).key).toBe('notifications.text.like')
    expect(text('en', post)).toBe('<b>Олена Коваль</b> liked your post')
  })

  it('opens the post it is about', () => {
    expect(notificationPath(liked(1), me.handle!)).toBe(`/p/${liked(1).post!.id}`)
  })
})

describe('notificationPath', () => {
  it('leads to the person, the group, or the post', () => {
    expect(notificationPath(view({ type: 'friend_request' }), me.handle!)).toBe('/u/olena')
    expect(notificationPath(view({ type: 'group_invite', group: cats }), me.handle!)).toBe('/g/kyiv_cats')
    expect(notificationPath(view({ type: 'group_join_request', group: cats }), me.handle!)).toBe(
      '/g/kyiv_cats/settings/members',
    )
    // A group of another server opens in this app, by its full address.
    const elsewhere = { ...cats, handle: '@kyiv_cats@b.example', url: 'https://b.example/groups/kyiv_cats' }
    expect(notificationPath(view({ type: 'group_invite', group: elsewhere }), me.handle!)).toBe(
      '/g/@kyiv_cats@b.example',
    )
    expect(notificationPath(view({ type: 'group_join_approved', group: elsewhere }), me.handle!)).toBe(
      '/g/@kyiv_cats@b.example',
    )
    expect(
      notificationPath(view({ type: 'wall_post', post: { id: 'p', excerpt: '', wall: me } }), me.handle!),
    ).toBe('/p/p')
    expect(
      notificationPath(view({ type: 'like', post: { id: 'p', excerpt: '', wall: cats } }), me.handle!),
    ).toBe('/p/p')
  })

  it('leads to the page of a person on another server, in the app, as for a person here', () => {
    const bob = { ...actor('bob', 'Bob'), handle: '@bob@b.example:3102', url: 'http://b.example:3102/users/bob' }
    expect(notificationPath(view({ type: 'friend_request', actors: [bob] }), me.handle!)).toBe('/u/@bob@b.example:3102')
    expect(notificationPath(view({ type: 'friend_accepted', actors: [bob] }), me.handle!)).toBe('/u/@bob@b.example:3102')
    // About a post or a group: that, wherever the person is.
    expect(
      notificationPath(view({ type: 'comment', actors: [bob], post: { id: 'p', excerpt: '', wall: me } }), me.handle!),
    ).toBe('/p/p')
    expect(notificationPath(view({ type: 'friend_request', actors: [olena] }), me.handle!)).toBe('/u/olena')
  })
})

describe('typesOf', () => {
  it('maps the list tabs to the types they show', () => {
    expect(typesOf('all')).toBeUndefined()
    expect(typesOf('friends')).toEqual(['friend_request', 'friend_accepted'])
    expect(typesOf('groups')).toEqual(['group_invite', 'group_join_request', 'group_join_approved'])
  })
})

describe('withMuted', () => {
  it('turns a type off once, and on again', () => {
    expect(withMuted([], 'wall_post', true)).toEqual(['wall_post'])
    expect(withMuted(['wall_post'], 'wall_post', true)).toEqual(['wall_post'])
    expect(withMuted(['wall_post', 'friend_request'], 'wall_post', false)).toEqual(['friend_request'])
  })
})

describe('SETTING_GROUPS', () => {
  it('offers each type the server writes today, and message pushes, once', () => {
    const types = SETTING_GROUPS.flatMap((group) => group.types)
    expect(new Set(types).size).toBe(types.length)
    expect([...types].sort()).toEqual([
      'comment',
      'friend_accepted',
      'friend_request',
      'group_invite',
      'group_join_approved',
      'group_join_request',
      'like',
      'message',
      'reaction',
      'reply',
      'repost',
      'wall_post',
    ])
  })
})

describe('notificationMessage for a reaction to a comment', () => {
  const text = (lng: 'uk' | 'en', v: NotificationView) => {
    const { key, values } = notificationMessage(v)
    return i18n.getFixedT(lng)(key, values)
  }
  const reacted = (count: number, emoji: string | null = '🔥') =>
    view({
      type: 'reaction',
      actors: [olena, ivan],
      actorCount: count,
      emoji,
      post: { id: 'p', excerpt: 'Допис', wall: me },
      comment: { id: 'c', excerpt: 'Коментар' },
    })

  it('says with what emoji, and counts the others without one', () => {
    expect(text('en', reacted(1))).toBe('<b>Олена Коваль</b> reacted 🔥 to your comment')
    expect(text('uk', reacted(1))).toBe('Реакція 🔥 на ваш коментар: <b>Олена Коваль</b>')
    expect(text('en', reacted(3))).toBe('<b>Олена Коваль</b> and 2 others reacted to your comment')
    expect(text('uk', reacted(6))).toBe('На ваш коментар відреагували <b>Олена Коваль</b> та ще 5 людей')
  })

  it('names no emoji once it was taken back', () => {
    expect(text('en', reacted(1, null))).toBe('<b>Олена Коваль</b> reacted to your comment')
    expect(text('uk', reacted(1, null))).toBe('Реакція на ваш коментар: <b>Олена Коваль</b>')
  })

  it('can be turned off with the posts', () => {
    expect(SETTING_GROUPS.find((group) => group.id === 'posts')?.types).toContain('reaction')
  })
})
