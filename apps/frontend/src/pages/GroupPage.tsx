import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { Composer, type PostDraft } from '../components/Composer'
import { PostList } from '../components/PostList'
import { postFromDraft } from '../lib/posts'
import {
  ME_ID,
  type Post,
  groupMembers,
  groupPosts,
  groups,
  myPersonaByGroup,
  personas,
  users,
} from '../mocks/data'
import page from './Page.module.css'
import styles from './GroupPage.module.css'

export function GroupPage() {
  const { t } = useTranslation()
  const { slug = '' } = useParams()
  const group = Object.values(groups).find((g) => g.slug === slug)
  const me = users[ME_ID]
  const persona = group ? personas[myPersonaByGroup[group.id]] : undefined

  const [as, setAs] = useState<'persona' | 'main'>(persona ? 'persona' : 'main')
  const [posts, setPosts] = useState<Post[]>(() =>
    groupPosts.filter((p) => p.target?.kind === 'group' && p.target.groupId === group?.id),
  )

  if (!group) {
    return (
      <Card>
        <p>{t('group.notFound')}</p>
      </Card>
    )
  }

  const identities = [
    ...(persona ? [{ id: 'persona' as const, name: persona.name, initial: persona.initial, color: persona.avatarColor }] : []),
    { id: 'main' as const, name: me.name, initial: me.initial, color: me.avatarColor },
  ]
  const asPersona = as === 'persona' && persona

  function publish(draft: PostDraft) {
    const post: Post = {
      ...postFromDraft(
        draft,
        asPersona ? { kind: 'persona', personaId: persona!.id } : { kind: 'user', userId: ME_ID },
        { kind: 'group', groupId: group!.id },
      ),
      role: asPersona ? 'persona' : undefined,
    }
    setPosts((prev) => [post, ...prev])
  }

  return (
    <div className={page.withAside}>
      <main className={page.stack}>
        <Card padded={false} className={styles.hero}>
          <div className={styles.cover} />
          <div className={styles.identity}>
            <Avatar initial={group.initial} color={group.avatarColor} size={104} shape="square" ring className={styles.avatar} />
            <div className={styles.names}>
              <h1 className={styles.name}>{group.name}</h1>
              <div className={styles.sub}>
                {group.handle} · {t('group.open')} · {t('group.members', { count: group.memberCount })}
              </div>
            </div>
            <Button className={styles.join}>{t('group.joined')}</Button>
          </div>
          <p className={styles.description}>{group.description}</p>
        </Card>

        <Card>
          <div className={styles.identities}>
            <fieldset className={styles.identityList}>
              <legend className={styles.writingAs}>{t('group.writingAs')}</legend>
              {identities.map((i) => (
                <label key={i.id} className={styles.identityOption}>
                  <input
                    type="radio"
                    name="post-as"
                    value={i.id}
                    className="visually-hidden"
                    checked={as === i.id}
                    onChange={() => setAs(i.id)}
                  />
                  <Avatar initial={i.initial} color={i.color} size={28} />
                  {i.name}
                </label>
              ))}
            </fieldset>
            {persona && <span className={styles.future}>{t('group.futureIdea')}</span>}
          </div>
          {asPersona && (
            <p className={styles.personaNote}>
              <Trans i18nKey="group.personaNote" components={{ b: <b /> }} />{' '}
              <Link to="/settings">{t('group.change')}</Link>
            </p>
          )}
          <Composer
            label={t('group.newPost')}
            placeholder={asPersona ? t('group.placeholderPersona', { name: persona!.name.split(',')[0] }) : t('group.placeholderMain')}
            place="group"
            hint={t('composer.hint.group')}
            onSubmit={publish}
          />
        </Card>

        <PostList posts={posts} showHandle={false} onDelete={(post) => setPosts((prev) => prev.filter((p) => p !== post))} />
      </main>

      <aside className={page.aside}>
        <Card>
          <CardTitle count={group.memberCount}>{t('group.membersTitle')}</CardTitle>
          <ul className={styles.members}>
            {groupMembers.map((m, n) => (
              <li key={n}>
                <Avatar initial={m.initial} color={m.avatarColor} size={48} />
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <CardTitle>{t('group.about')}</CardTitle>
          <p className={page.mutedText}>
            <Trans i18nKey="group.groupServer" values={{ host: group.server }} components={{ b: <b /> }} />
          </p>
          <p className={page.mutedText}>{t('group.moderators', { names: group.moderators.join(', ') })}</p>
          <Link to="#" className={styles.small}>
            {t('group.rules')}
          </Link>
        </Card>
      </aside>
    </div>
  )
}
