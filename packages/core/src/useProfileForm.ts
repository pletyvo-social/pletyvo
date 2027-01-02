import { ApiError } from '@pletyvo/api-client/api'
import i18n from 'i18next'
import { useEffect, useRef, useState } from 'react'
import type { DraftDevice } from './drafts/draftFiles'
import { IMAGE_TYPES, isWebUrl, LIMITS, type MyProfile, type PictureFiles, useMyProfile } from './myProfile'
import { usePicturePick } from './usePicturePick'

type Picture = 'avatar' | 'cover'
const URL_OF = { avatar: 'avatarUrl', cover: 'coverUrl' } as const satisfies Record<Picture, keyof MyProfile>

/** Keys of `profileEdit.errors.picture`. */
export type PictureError = 'type' | 'size' | 'broken'
/** Keys of `profileEdit.errors`, translated where they are shown, so they follow the language. */
export type ProfileErrors = {
  displayName?: 'nameRequired'
  birthDate?: 'birthDate'
  /** By the row the link is in. */
  links?: Record<number, { label?: 'linkLabel'; url?: 'linkUrl' }>
}

export const EARLIEST_BIRTH_DATE = '1900-01-01'
/** Today in UTC, `YYYY-MM-DD`, as the backend checks a birthday. */
export const latestBirthDate = () => new Date().toISOString().slice(0, 10)

/** How many more characters fit, once that is worth saying; null before. UTF-16 units, as the backend counts them. */
export function leftToSay(value: string, max: number): number | null {
  const left = max - value.length
  return left > max * 0.2 ? null : left
}

/** Checks the form as it is shown, so the errors of links keep the indices of its rows. */
function check(draft: MyProfile): ProfileErrors {
  const errors: ProfileErrors = {}
  if (!draft.displayName.trim()) errors.displayName = 'nameRequired'
  // A typed year can be anything.
  if (draft.birthDate && (draft.birthDate < EARLIEST_BIRTH_DATE || draft.birthDate > latestBirthDate())) errors.birthDate = 'birthDate'
  draft.links.forEach((link, row) => {
    const label = link.label.trim()
    const url = link.url.trim()
    if (!label && !url) return // an empty row is dropped on save
    const wrong = { label: label ? undefined : ('linkLabel' as const), url: isWebUrl(url) ? undefined : ('linkUrl' as const) }
    if (wrong.label || wrong.url) errors.links = { ...errors.links, [row]: wrong }
  })
  return errors
}

const cleaned = (draft: MyProfile): MyProfile => ({
  ...draft,
  displayName: draft.displayName.trim(),
  summary: draft.summary.trim(),
  location: draft.location.trim(),
  music: draft.music.trim(),
  quote: draft.quote.trim(),
  // A row left completely empty is just dropped.
  links: draft.links.map((link) => ({ label: link.label.trim(), url: link.url.trim() })).filter((link) => link.label || link.url),
})

/** The form where one changes one's own profile: nothing of it is sent before `submit()`. */
export function useProfileForm(device: Pick<DraftDevice, 'isForeign' | 'toJpeg' | 'show' | 'letGo'>) {
  const { profile, save } = useMyProfile()
  const [draft, setDraft] = useState(profile)
  const [errors, setErrors] = useState<ProfileErrors>({})
  const [pictureErrors, setPictureErrors] = useState<Partial<Record<Picture, PictureError>>>({})
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<{ message: string; details: string[] }>()
  const { reading, read, cancel } = usePicturePick<Picture>(device)
  /** The picked files, uploaded on save; the draft holds only their previews. */
  const files = useRef<PictureFiles>({})
  /** Previews made here, let go of once replaced, taken out or left: the saved profile shows the server's copies. */
  const previews = useRef(new Set<string>())
  const { letGo } = device
  useEffect(() => {
    const urls = previews.current
    return () => {
      urls.forEach(letGo)
      urls.clear()
    }
  }, [letGo])

  const set = <K extends keyof MyProfile>(key: K, value: MyProfile[K]) => setDraft((now) => ({ ...now, [key]: value }))
  const setLinks = (to: (links: MyProfile['links']) => MyProfile['links']) => setDraft((now) => ({ ...now, links: to(now.links) }))
  const refuse = (picture: Picture, error?: PictureError) => setPictureErrors((now) => ({ ...now, [picture]: error }))

  function show(picture: Picture, url?: string) {
    const before = draft[URL_OF[picture]]
    if (before && previews.current.delete(before)) letGo(before)
    if (url) previews.current.add(url)
    set(URL_OF[picture], url)
  }

  function take(picture: Picture, file: File | null) {
    const error = !file ? 'broken' : !IMAGE_TYPES.includes(file.type) ? 'type' : file.size > LIMITS.uploadBytes ? 'size' : undefined
    refuse(picture, error)
    if (!file || error) return
    files.current[picture] = file
    show(picture, device.show(file))
  }

  return {
    draft,
    set,
    addLink: () => setLinks((links) => [...links, { label: '', url: '' }]),
    setLink: (row: number, field: 'label' | 'url', value: string) =>
      setLinks((links) => links.map((link, i) => (i === row ? { ...link, [field]: value } : link))),
    removeLink(row: number) {
      setLinks((links) => links.filter((_, i) => i !== row))
      setErrors((now) => ({ ...now, links: undefined }))
    },
    pick: (picture: Picture, file: File) => read(picture, file, (ready) => take(picture, ready)),
    removePicture(picture: Picture) {
      cancel(picture)
      refuse(picture)
      delete files.current[picture]
      show(picture)
    },
    errors,
    pictureErrors,
    /** A picked picture is still being read: it can't be saved yet. */
    reading,
    /** Whether it differs from the profile. */
    dirty: JSON.stringify(draft) !== JSON.stringify(profile),
    /** It stays so once it is saved: the form is about to go. */
    saving,
    /** Why it couldn't be saved. */
    failure,
    /** Saves it: true once it is. Else it stays, and `errors` or `failure` say why. */
    async submit(): Promise<boolean> {
      if (reading) return false
      const wrong = check(draft)
      setErrors(wrong)
      if (wrong.displayName || wrong.birthDate || wrong.links) return false
      setSaving(true)
      setFailure(undefined)
      try {
        await save(cleaned(draft), files.current)
        return true
      } catch (error) {
        setSaving(false)
        setFailure(
          error instanceof ApiError
            ? { message: error.message, details: error.issues.map((issue) => issue.message) }
            : { message: i18n.t('app.errors.unexpected'), details: [] },
        )
        return false
      }
    },
  }
}
