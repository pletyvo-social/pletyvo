import { matchPath } from 'react-router'

/*
 * The pages the app shows, as App.tsx routes them. Other paths of this
 * origin are the server's own (/posts/…, /users/…, /media/…, /api/…): the
 * app's catch-all would turn them into the feed. A page missing here still
 * opens, only with a full load: keep the list in step with App.tsx.
 */
const PAGES = [
  '/',
  '/feed',
  '/me',
  '/me/edit',
  '/me/stickers',
  '/me/stickers/new',
  '/u/:username/stickers',
  '/g/:slug/stickers',
  '/stickers/:id/edit',
  '/me/photos',
  '/me/photos/posts',
  '/u/:username',
  '/u/:username/photos',
  '/u/:username/photos/posts',
  '/albums/:id',
  '/p/:id',
  '/groups',
  '/g/new',
  '/g/:slug',
  '/g/:slug/members',
  '/g/:slug/settings',
  '/g/:slug/settings/members',
  '/g/:slug/personas',
  '/persona/:name',
  '/friends',
  '/notifications',
  '/messages',
  '/messages/:id',
  '/search',
  '/settings',
  '/moderation',
  '/moderation/federations',
  '/moderation/rules',
]

/** Whether `pathname` is a page the app's router shows. */
export function isAppPage(pathname: string): boolean {
  return PAGES.some((pattern) => matchPath(pattern, pathname) !== null)
}

/** Loads `url` of this origin in place of the app: the server answers it (and may send the app back to a page of its own). */
export function openPage(url: string): void {
  location.assign(url)
}
