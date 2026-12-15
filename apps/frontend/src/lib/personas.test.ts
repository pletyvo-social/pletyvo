import { beforeEach, describe, expect, it } from 'vitest'
import { identitiesOf, rememberIdentity, rememberedIdentity, type Persona } from './personas'
import type { ActorSummary, GroupView } from './views'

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
const group = (moderate: boolean) =>
  ({
    id: 'dungeons',
    slug: 'dungeons',
    handle: '@dungeons@example.org',
    url: 'https://example.org/groups/dungeons',
    name: 'Saturday Dungeons',
    appearance: { avatar: null },
    permissions: { edit: false, post: true, moderate },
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
})

describe('the remembered choice', () => {
  beforeEach(() => localStorage.clear())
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
