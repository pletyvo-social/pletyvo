import { type ReactElement, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Linking, Platform } from 'react-native'
import { NoCamera, NoCameraAccess, pickFiles, pickPhotos, takePhoto, takeVideo } from '../device/pick'
import { ask, tell } from './ask'
import { Menu, type MenuItem } from './Menu'
import { pageCovered } from './reader'

type Options = {
  /** What the button says, which heads the list of where to take them from. */
  label: string
  /** How many more go in. */
  max: number
  /** Whether videos go too. */
  videos?: boolean
  /** Nothing of a camera's fits: only what is on the phone already is offered, and only files of these types. */
  types?: readonly string[]
  onFiles: (files: File[]) => void
}

/** Photos and videos for what is being written: `attach` asks where to take them from. */
export function useAttach({ label, max, videos = false, types, onFiles }: Options): {
  attach: () => void
  /** The system copies what was chosen for the app, which takes a while for a video from the cloud. */
  waiting: boolean
  menu: ReactElement
} {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [waiting, setWaiting] = useState(false)

  async function from(pick: () => Promise<File[]>) {
    setWaiting(true)
    try {
      const files = await pick()
      if (files.length > 0) onFiles(files)
    } catch (error) {
      if (error instanceof NoCameraAccess) void offerSettings()
      else void tell(t(error instanceof NoCamera ? 'phone.pick.noCamera' : 'phone.pick.failed'))
    } finally {
      if (Platform.OS === 'ios') pageCovered(false, 'other')
      setWaiting(false)
    }
  }

  async function offerSettings() {
    const question = { title: t('phone.pick.noAccess.title'), body: t('phone.pick.noAccess.body') }
    if (await ask({ ...question, confirm: t('phone.pick.noAccess.settings'), plain: true })) void Linking.openSettings()
  }

  const items: MenuItem[] = [
    { id: 'library', label: t('phone.pick.library'), icon: 'image', onSelect: () => void from(() => pickPhotos({ max, videos })) },
    ...(types ? [] : [{ id: 'photo', label: t('phone.pick.photo'), icon: 'camera' as const, onSelect: () => void from(takePhoto) }]),
    ...(videos ? [{ id: 'video', label: t('phone.pick.video'), icon: 'video' as const, onSelect: () => void from(takeVideo) }] : []),
    {
      id: 'file',
      label: t('phone.pick.file'),
      icon: 'file',
      onSelect: () => void from(() => pickFiles(types ?? (videos ? ['image/*', 'video/*'] : ['image/*']))),
    },
  ]
  return { attach: () => setOpen(true), waiting, menu: <Menu label={label} items={items} open={open} onOpenChange={setOpen} /> }
}
