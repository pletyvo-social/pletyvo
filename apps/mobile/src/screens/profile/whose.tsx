import { initialOf } from '@pletyvo/core/myProfile'
import { actorName, avatarColorOf } from '@pletyvo/core/views'
import type { ProfileView } from '@pletyvo/types'
import { Stack } from 'expo-router'
import { useTranslation } from 'react-i18next'
import type { PhotoAbout } from '../posts/viewing'

/** Whose the photos of a page are, for the viewer. */
export function aboutPerson(person: ProfileView): PhotoAbout {
  const name = actorName(person)
  return {
    name,
    detail: person.handle,
    avatar: { initial: initialOf(name), color: avatarColorOf(person.handle), src: person.appearance.avatar?.smallUrl },
  }
}

/** The bar above photos says whose they are: one's own are just photos. */
export function PhotosOf({ name, own }: { name: string; own: boolean }) {
  const { t } = useTranslation()
  return <Stack.Screen options={{ title: own ? t('albums.title') : t('albums.backToPhotos', { name }) }} />
}
