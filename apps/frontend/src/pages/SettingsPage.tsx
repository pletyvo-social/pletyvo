import { usePickColorScheme } from '@pletyvo/core/accountColorScheme'
import { themes, themeTypes } from '@pletyvo/core/themes'
import { useTranslation } from 'react-i18next'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { LanguageSelect } from '../components/LanguageSelect'
import { MessagesSettingsCard } from '../components/MessagesSettingsCard'
import { NotificationSettingsCard } from '../components/NotificationSettingsCard'
import { ServerRulesCard } from '../components/ServerRulesCard'
import { requestInstall, useAvailableInstall } from '../lib/installPrompt'
import { useTheme } from '../theme/ThemeProvider'
import page from './Page.module.css'
import styles from './SettingsPage.module.css'

export function SettingsPage() {
  const { t } = useTranslation()
  return (
    <main className={page.stack}>
      <h1 className={styles.title}>{t('settings.title')}</h1>
      <Card>
        <LanguageSelect showLabel />
      </Card>
      <ColorSchemeCard />
      <NotificationSettingsCard />
      <MessagesSettingsCard />
      <InstallCard />
      <ServerRulesCard />
      <Card>
        <CardTitle>
          {t('settings.moveProfile')} <span className={styles.badge}>{t('settings.inProgress')}</span>
        </CardTitle>
        <p className={page.mutedText}>{t('settings.moveProfileText')}</p>
      </Card>
    </main>
  )
}

/** The colour scheme, by type; kept on the account, so every device shows the same. */
function ColorSchemeCard() {
  const { t } = useTranslation()
  const shown = useTheme()
  const { theme } = shown
  const { pick, error } = usePickColorScheme(shown)
  return (
    <Card>
      <CardTitle>{t('settings.colorScheme')}</CardTitle>
      {themeTypes.map((type) => {
        const ofType = themes.filter((th) => th.type === type)
        if (ofType.length === 0) return null
        return (
          <fieldset key={type} className={styles.themeGroup}>
            <legend className={styles.themeType}>{t(`settings.colorSchemeTypes.${type}`)}</legend>
            <div className={styles.themes}>
              {ofType.map((th) => (
                <label key={th.id} className={styles.theme}>
                  <input
                    type="radio"
                    name="theme"
                    value={th.id}
                    className="visually-hidden"
                    checked={th.id === theme.id}
                    onChange={() => pick(th)}
                  />
                  <span className={styles.swatches} aria-hidden="true">
                    {(['header', 'bg', 'surface', 'link', 'text'] as const).map((k) => (
                      <span key={k} style={{ background: th.colors[k] }} />
                    ))}
                  </span>
                  {t(`theme.${th.nameKey}` as 'theme.zatyshok')}
                </label>
              ))}
            </div>
          </fieldset>
        )
      })}
      {error && (
        <p className={styles.error} role="alert">
          {t('settings.colorSchemeNotSaved')} {error}
        </p>
      )}
      <p className={page.mutedText}>{t('settings.colorSchemeHint')}</p>
    </Card>
  )
}

/**
 * Opens the install offer from AppShell on request, also after a no to it.
 * Not shown inside the installed app, nor where the browser can't install it.
 */
function InstallCard() {
  const { t } = useTranslation()
  const kind = useAvailableInstall()
  if (!kind) return null
  return (
    <Card>
      <CardTitle>{t('settings.install.title')}</CardTitle>
      <p className={page.mutedText}>{t(`install.${kind}.text`)}</p>
      <Button variant="secondary" size="sm" className={styles.installButton} onClick={requestInstall} aria-haspopup="dialog">
        {t(`settings.install.${kind}`)}
      </Button>
    </Card>
  )
}
