import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Card } from '../components/Card'
import { groups, myGroupIds } from '../mocks/data'
import page from './Page.module.css'
import styles from './GroupsPage.module.css'

export function GroupsPage() {
  const { t } = useTranslation()
  return (
    <main className={page.stack}>
      <h1 className={styles.title}>{t('group.listTitle')}</h1>
      {myGroupIds.map((id) => {
        const g = groups[id]
        return (
          <Card key={id} as="article" className={styles.row}>
            <Avatar initial={g.initial} color={g.avatarColor} size={56} shape="square" />
            <div className={styles.info}>
              <Link to={`/g/${g.slug}`} className={styles.name}>
                {g.name}
              </Link>
              <div className={page.mutedText}>
                {g.handle} · {t('group.members', { count: g.memberCount })}
              </div>
              <p>{g.description}</p>
            </div>
          </Card>
        )
      })}
    </main>
  )
}
