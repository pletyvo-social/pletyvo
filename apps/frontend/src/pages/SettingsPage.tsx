import { useTranslation } from 'react-i18next'
import { Card, CardTitle } from '../components/Card'
import { LanguageSelect } from '../components/LanguageSelect'
import { NotificationSettingsCard } from '../components/NotificationSettingsCard'
import { useTheme } from '../theme/ThemeProvider'
import { themes } from '../theme/themes'
import page from './Page.module.css'
import styles from './SettingsPage.module.css'

export function SettingsPage() {
  const { t } = useTranslation()
  const { theme, setTheme } = useTheme()
  return (
    <main className={page.stack}>
      <h1 className={styles.title}>{t('settings.title')}</h1>
      <Card>
        <LanguageSelect showLabel />
      </Card>
      <Card>
        <CardTitle>{t('settings.theme')}</CardTitle>
        <fieldset className={styles.themes}>
          <legend className="visually-hidden">{t('settings.theme')}</legend>
          {themes.map((th) => (
            <label key={th.id} className={styles.theme}>
              <input
                type="radio"
                name="theme"
                value={th.id}
                className="visually-hidden"
                checked={th.id === theme.id}
                onChange={() => setTheme(th)}
              />
              <span className={styles.swatches} aria-hidden="true">
                {(['header', 'header-control', 'active', 'bg', 'surface', 'text'] as const).map((k) => (
                  <span key={k} style={{ background: th.colors[k] }} />
                ))}
              </span>
              {t(`theme.${th.nameKey}` as 'theme.zatyshok')}
            </label>
          ))}
        </fieldset>
        <p className={page.mutedText}>{t('settings.themeHint')}</p>
      </Card>
      <NotificationSettingsCard />
      <Card>
        <CardTitle>
          {t('settings.moveProfile')} <span className={styles.badge}>{t('settings.inProgress')}</span>
        </CardTitle>
        <p className={page.mutedText}>{t('settings.moveProfileText')}</p>
      </Card>
    </main>
  )
}
