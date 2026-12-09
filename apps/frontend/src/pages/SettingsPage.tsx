import { useTranslation } from 'react-i18next'
import { Card, CardTitle } from '../components/Card'
import { LanguageSelect } from '../components/LanguageSelect'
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
        <div className={styles.themes} role="radiogroup" aria-label={t('settings.theme')}>
          {themes.map((th) => (
            <button
              key={th.id}
              type="button"
              role="radio"
              aria-checked={th.id === theme.id}
              className={styles.theme}
              onClick={() => setTheme(th)}
            >
              <span className={styles.swatches} aria-hidden="true">
                {(['header', 'header-control', 'active', 'bg', 'surface', 'text'] as const).map((k) => (
                  <span key={k} style={{ background: th.colors[k] }} />
                ))}
              </span>
              {t(`theme.${th.nameKey}` as 'theme.zatyshok')}
            </button>
          ))}
        </div>
        <p className={page.mutedText}>{t('settings.themeHint')}</p>
      </Card>
    </main>
  )
}
