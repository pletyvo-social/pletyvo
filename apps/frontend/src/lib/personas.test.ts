import { device } from '@pletyvo/api-client/test/device'
import type { ActorSummary, GroupView, Persona } from '@pletyvo/types'
import { beforeEach, describe, expect, it } from 'vitest'
import { identitiesOf, rememberIdentity, rememberedIdentity } from './personas'

const actor = (id: string, type: ActorSummary['type'] = 'person'): ActorSummary => ({
  id,
  type,
  username: id,
  handle: `@${id}@example.org`,
  displayName: id,
  verified: false,
  url: `https://example.org/${id}`,
  avatar: null,
  persona: type === 'persona' ? { accent: 'sand', deleted: false } : null,
})
const persona = (id: string) => ({ actor: actor(id, 'persona') }) as Persona
const group = (writeAsGroup: boolean, membersWriteAsGroup = false) =>
  ({
    id: 'dungeons',
    slug: 'dungeons',
    handle: '@dungeons@example.org',
    url: 'https://example.org/groups/dungeons',
    name: 'Saturday Dungeons',
    appearance: { avatar: null },
    membersWriteAsGroup,
    permissions: { edit: false, post: true, writeAsGroup, moderate: writeAsGroup && !membersWriteAsGroup },
  }) as unknown as GroupView

describe('identitiesOf', () => {
  it('lists me, then my personas, then the group for a moderator', () => {
    const me = actor('me')
    expect(identitiesOf(me, [persona('torvald'), persona('elvira')], group(true)).map((i) => [i.kind, i.key])).toEqual([
      ['me', 'me'],
      ['persona', 'torvald'],
      ['persona', 'elvira'],
      ['group', 'dungeons'],
    ])
  })

  it('leaves the group out for a member', () => {
    expect(identitiesOf(actor('me'), [], group(false)).map((i) => i.kind)).toEqual(['me'])
  })

  it('marks the group as moderators’ only unless it lets members write as it', () => {
    expect(identitiesOf(actor('me'), [], group(true)).at(-1)).toMatchObject({ kind: 'group', moderatorsOnly: true })
    expect(identitiesOf(actor('me'), [], group(true, true)).at(-1)).toMatchObject({ kind: 'group', moderatorsOnly: false })
  })
})

describe('the remembered choice', () => {
  beforeEach(() => device.reset())
  const choices = identitiesOf(actor('me'), [persona('torvald')], group(false))

  it('comes back for the same group', () => {
    rememberIdentity('dungeons', 'torvald')
    expect(rememberedIdentity('dungeons', choices).key).toBe('torvald')
    expect(rememberedIdentity('other', choices).key).toBe('me')
  })

  it('falls back to me once it is gone', () => {
    rememberIdentity('dungeons', 'deleted_one')
    expect(rememberedIdentity('dungeons', choices).kind).toBe('me')
  })
})
