import { StickersPage, StickerEditor } from './pages/StickersPage'
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router'
import { AppShell } from './app/AppShell'
import { AuthLayout } from './app/AuthLayout'
import { RequireAdmin } from './app/RequireAdmin'
import { RequireSession } from './app/RequireSession'
import { RequireSignedOut } from './app/RequireSignedOut'
import { AlbumPage } from './pages/AlbumPage'
import { CreateGroupPage } from './pages/CreateGroupPage'
import { FeedPage } from './pages/FeedPage'
import { FriendsPage } from './pages/FriendsPage'
import { GroupMembersPage } from './pages/GroupMembersPage'
import { GroupPage } from './pages/GroupPage'
import { GroupSettingsPage, type SettingsTab } from './pages/GroupSettingsPage'
import { GroupsPage } from './pages/GroupsPage'
import { LoginPage } from './pages/LoginPage'
import { UpdateNotice } from './components/UpdateNotice'
import { MyProfileProvider } from './lib/MyProfileProvider'
import { NotificationsPage } from './pages/NotificationsPage'
import { EditProfilePage } from './pages/EditProfilePage'
import { MessagesPage } from './pages/MessagesPage'
import { ModerationPage } from './pages/ModerationPage'
import { PhotosPage } from './pages/PhotosPage'
import { PostPhotosPage } from './pages/PostPhotosPage'
import { PostPage } from './pages/PostPage'
import { ProfilePage } from './pages/ProfilePage'
import { PersonaPage } from './pages/PersonaPage'
import { PersonasPage } from './pages/PersonasPage'
import { RegisterPage } from './pages/RegisterPage'
import { RulesPage } from './pages/RulesPage'
import { SearchPage } from './pages/SearchPage'
import { SettingsPage } from './pages/SettingsPage'
import { ThemeProvider } from './theme/ThemeProvider'

export default function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<AuthLayout />}>
            <Route element={<RequireSignedOut />}>
              <Route path="login" element={<LoginPage />} />
              <Route path="register" element={<RegisterPage />} />
            </Route>
            <Route path="rules" element={<RulesPage />} />
          </Route>
          {/* The app needs a sign-in; its pages read the person's own profile. */}
          <Route
            element={
              <RequireSession>
                <MyProfileProvider>
                  <AppShell />
                </MyProfileProvider>
              </RequireSession>
            }
          >
            <Route index element={<Navigate to="/feed" replace />} />
            <Route path="feed" element={<FeedPage />} />
            <Route path="me" element={<ProfilePage key="me" />} />
            <Route path="me/edit" element={<EditProfilePage />} />
            <Route path="me/stickers" element={<StickersPage />} />
            <Route path="me/stickers/new" element={<StickerEditor />} />
            <Route path="stickers/:id/edit" element={<StickerEditor />} />
            <Route path="u/:username/stickers" element={<StickersPage />} />
            <Route path="g/:slug/stickers" element={<StickersPage />} />
            <Route path="me/photos" element={<PhotosPage key="me" />} />
            <Route path="me/photos/posts" element={<PostPhotosPage key="me" />} />
            <Route path="u/:username" element={<KeyedProfile />} />
            <Route path="u/:username/photos" element={<KeyedPhotos />} />
            <Route path="u/:username/photos/posts" element={<KeyedPostPhotos />} />
            <Route path="albums/:id" element={<KeyedAlbum />} />
            <Route path="p/:id" element={<KeyedPost />} />
            <Route path="groups" element={<GroupsPage />} />
            <Route path="g/new" element={<CreateGroupPage />} />
            <Route path="g/:slug" element={<KeyedGroup />} />
            <Route path="g/:slug/members" element={<KeyedGroupMembers />} />
            <Route path="g/:slug/settings" element={<KeyedGroupSettings />} />
            <Route path="g/:slug/settings/members" element={<KeyedGroupSettings tab="members" />} />
            <Route path="g/:slug/personas" element={<KeyedPersonas />} />
            <Route path="persona/:name" element={<KeyedPersona />} />
            <Route path="friends" element={<FriendsPage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="messages" element={<MessagesPage />} />
            <Route path="messages/:id" element={<MessagesPage />} />
            <Route
              path="moderation"
              element={
                <RequireAdmin>
                  <ModerationPage tab="people" />
                </RequireAdmin>
              }
            />
            <Route
              path="moderation/federations"
              element={
                <RequireAdmin>
                  <ModerationPage tab="federations" />
                </RequireAdmin>
              }
            />
            <Route
              path="moderation/rules"
              element={
                <RequireAdmin>
                  <ModerationPage tab="rules" />
                </RequireAdmin>
              }
            />
            <Route path="search" element={<SearchPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/feed" replace />} />
          </Route>
        </Routes>
        {/* Every page, signed in or not: it follows the moves between them. */}
        <UpdateNotice />
      </BrowserRouter>
    </ThemeProvider>
  )
}

/** Remount per user/group so local state (wall, posts, identity) never leaks between pages. */
function KeyedProfile() {
  const { username } = useParams()
  return <ProfilePage key={username} />
}

function KeyedPhotos() {
  const { username } = useParams()
  return <PhotosPage key={username} />
}

function KeyedPostPhotos() {
  const { username } = useParams()
  return <PostPhotosPage key={username} />
}

function KeyedAlbum() {
  const { id } = useParams()
  return <AlbumPage key={id} />
}

function KeyedGroup() {
  const { slug } = useParams()
  return <GroupPage key={slug} />
}

function KeyedPersonas() {
  const { slug } = useParams()
  return <PersonasPage key={slug} />
}

function KeyedPersona() {
  const { name } = useParams()
  return <PersonaPage key={name} />
}

function KeyedGroupMembers() {
  const { slug } = useParams()
  return <GroupMembersPage key={slug} />
}

function KeyedGroupSettings({ tab }: { tab?: SettingsTab }) {
  const { slug } = useParams()
  return <GroupSettingsPage key={slug} tab={tab} />
}

function KeyedPost() {
  const { id } = useParams()
  return <PostPage key={id} />
}
