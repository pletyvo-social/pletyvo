import { useTranslation } from 'react-i18next'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { AppShell } from './app/AppShell'
import { FeedPage } from './pages/FeedPage'
import { GroupPage } from './pages/GroupPage'
import { GroupsPage } from './pages/GroupsPage'
import { PlaceholderPage } from './pages/PlaceholderPage'
import { ProfilePage } from './pages/ProfilePage'
import { SettingsPage } from './pages/SettingsPage'
import { ThemeProvider } from './theme/ThemeProvider'

export default function App() {
  const { t } = useTranslation()
  return (
    <ThemeProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<Navigate to="/feed" replace />} />
            <Route path="feed" element={<FeedPage />} />
            <Route path="me" element={<ProfilePage key="me" />} />
            <Route path="u/:userId" element={<ProfilePage />} />
            <Route path="groups" element={<GroupsPage />} />
            <Route path="g/:slug" element={<GroupPage />} />
            <Route path="friends" element={<PlaceholderPage title={t('nav.friends')} />} />
            <Route path="messages" element={<PlaceholderPage title={t('nav.messages')} />} />
            <Route path="search" element={<PlaceholderPage title={t('header.search')} />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/feed" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ThemeProvider>
  )
}
