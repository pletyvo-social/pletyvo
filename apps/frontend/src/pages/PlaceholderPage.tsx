import { useTranslation } from 'react-i18next'
import { Card } from '../components/Card'
import page from './Page.module.css'

export function PlaceholderPage({ title }: { title: string }) {
  const { t } = useTranslation()
  return (
    <main className={page.stack}>
      <Card>
        <h1 style={{ fontSize: 20 }}>{title}</h1>
        <p className={page.mutedText}>{t('placeholder.soon')}</p>
      </Card>
    </main>
  )
}
